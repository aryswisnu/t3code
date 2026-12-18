import {
  BotError,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  isProviderAvailable,
  MessageId,
  resolveProjectProviderInstanceEnabled,
  type Bot,
  type BotCreateInput,
  type BotEnsureHomeThreadInput,
  type BotEnsureHomeThreadResult,
  type BotMentionInput,
  type BotMentionResult,
  type BotMutationResult,
  type BotUpdateInput,
  type ModelSelection,
  type OrchestrationV2Actor,
  type NodeId,
  type OrchestrationV2Command,
  type OrchestrationV2CreationSource,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type RunId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  type LegacyProjectSettingsFields,
  resolveProjectSettings,
} from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as BotService from "./BotService.ts";

const isBotError = Schema.is(BotError);

const failWith =
  (message: string, botId?: BotEnsureHomeThreadInput["id"]) =>
  (cause: unknown): BotError =>
    isBotError(cause)
      ? cause
      : new BotError({ message, ...(botId === undefined ? {} : { botId }), cause });

export interface BotProvenance {
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
}

const USER_FROM_WEB: BotProvenance = { createdBy: "user", creationSource: "web" };
const FROM_SERVER: BotProvenance = { createdBy: "system", creationSource: "server" };

type MessageDispatch = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

const homeTitle = (bot: Pick<Bot, "avatar" | "name">) => `${bot.avatar} ${bot.name}`;

/** A message that starts with `@slug`, then the task. Only a leading mention counts. */
export const leadingBotMention = (
  text: string,
): { readonly slug: string; readonly text: string } | null => {
  const match = /^\s*@([a-z0-9-]+)\s+([\s\S]*\S)\s*$/u.exec(text);
  return match === null ? null : { slug: match[1]!, text: match[2]! };
};

/**
 * A home chat's model: the project's default, then the app's, then the first model that can run.
 * A configured model whose provider has not reported yet counts, since providers report after start.
 */
export const defaultHomeModel = (
  settings: ServerSettings,
  project: (LegacyProjectSettingsFields & { readonly id: ProjectId }) | null,
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection | null => {
  const ready = providers.filter(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      isProviderAvailable(provider) &&
      provider.auth.status !== "unauthenticated" &&
      resolveProjectProviderInstanceEnabled(settings, project?.id ?? null, provider.instanceId),
  );
  const configured = resolveProjectSettings(settings, project?.id ?? null, project).settings
    .defaultModelSelection;
  for (const selection of [configured, settings.defaultModelSelection]) {
    if (!selection) continue;
    const reported = providers.some((provider) => provider.instanceId === selection.instanceId);
    const runs = ready.some(
      (provider) =>
        provider.instanceId === selection.instanceId &&
        provider.models.find((model) => model.slug === selection.model)?.isLegacy !== true,
    );
    if (runs || !reported) return selection;
  }
  const models = ready.flatMap((provider) =>
    provider.models
      .filter((model) => model.isLegacy !== true)
      .map((model) => ({ instanceId: provider.instanceId, model })),
  );
  const fallback = models.find(({ model }) => model.isDefault === true) ?? models[0];
  return fallback ? { instanceId: fallback.instanceId, model: fallback.model.slug } : null;
};

// Fields that make a send more than a plain message, so it keeps its own turn.
const NON_PLAIN_SEND_FIELDS = [
  "guestMessageId",
  "notification",
  "scheduledTaskId",
  "senderThreadId",
  "linkedSender",
  "idleCompaction",
  "freshContext",
  "outputSchema",
  "sourcePlanRef",
  "restartContinuationOfRunId",
  "usageLimitContinuationOfRunId",
  "manualContinuationOfRunId",
  "steerFollowUpOfRunId",
  "usageLimitRecoveryRequestId",
  "delegatedCompletion",
] as const satisfies ReadonlyArray<keyof MessageDispatch>;

const isPlainSend = (command: MessageDispatch) =>
  command.attachments.length === 0 &&
  (command.context === undefined || command.context.records.length === 0) &&
  command.dispatchMode.type !== "defer_start" &&
  NON_PLAIN_SEND_FIELDS.every((field) => command[field] === undefined);

/** The task an `@bot` mention starts: a child of the caller's run, with the caller's model and modes. */
export const mentionTask = (input: {
  readonly mention: BotMentionInput;
  readonly bot: Pick<Bot, "id" | "name" | "avatar">;
  readonly caller: Pick<
    OrchestrationV2ThreadShell,
    "modelSelection" | "runtimeMode" | "interactionMode"
  >;
  readonly run: { readonly id: RunId; readonly rootNodeId: NodeId };
  readonly provenance?: BotProvenance;
}) =>
  ({
    type: "delegated_task.request",
    ...(input.provenance ?? USER_FROM_WEB),
    commandId: input.mention.commandId,
    parentThreadId: input.mention.threadId,
    parentRunId: input.run.id,
    parentNodeId: input.run.rootNodeId,
    task: input.mention.text,
    title: homeTitle(input.bot),
    modelSelection: input.caller.modelSelection,
    runtimeMode: input.caller.runtimeMode,
    interactionMode: input.caller.interactionMode,
    completionWake: "always",
    botId: input.bot.id,
  }) as const;

export class BotThreads extends Context.Service<
  BotThreads,
  {
    /** The bot's home chat, launched in its home project (or the first project) when missing. */
    readonly ensureHomeThread: (
      input: BotEnsureHomeThreadInput,
      provenance?: BotProvenance,
    ) => Effect.Effect<BotEnsureHomeThreadResult, BotError>;
    /** Posts the text to the caller thread and runs the bot there as a delegated task. */
    readonly mention: (input: BotMentionInput) => Effect.Effect<BotMentionResult, BotError>;
    /** Creates the bot with its home chat, so every client can reach it. */
    readonly create: (input: BotCreateInput) => Effect.Effect<BotMutationResult, BotError>;
    /** Updates the bot, keeps its home chat's title and opens a new one after a project move. */
    readonly update: (input: BotUpdateInput) => Effect.Effect<BotMutationResult, BotError>;
    /** Opens a home chat for every bot without one. */
    readonly ensureAllHomeThreads: Effect.Effect<void>;
    /**
     * Runs a plain `@slug task` message from any client as a mention of that bot. Null when the
     * message is not one, so it takes its normal turn.
     */
    readonly routeMessage: (
      command: MessageDispatch,
    ) => Effect.Effect<Orchestrator.OrchestratorV2DispatchResult | null, BotError>;
  }
>()("t3/bots/BotThreads") {}

const make = Effect.gen(function* () {
  const bots = yield* BotService.BotService;
  const projects = yield* ProjectService.ProjectService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettingsService.ServerSettingsService;
  // One home chat per bot, even when the desktop opens it while the server makes it.
  const homeLock = yield* Semaphore.make(1);

  const homeProject = Effect.fn("BotThreads.homeProject")(function* (
    homeProjectId: ProjectId | null,
  ) {
    if (homeProjectId !== null) return homeProjectId;
    const shells = yield* projects.listShells();
    const first = shells.find((project) => project.archivedAt == null);
    if (first === undefined) {
      return yield* new BotError({ message: "Add a project first: a bot's home chat needs one." });
    }
    return first.id;
  });

  const openHomeThread = Effect.fn("BotThreads.ensureHomeThread")(function* (
    input: BotEnsureHomeThreadInput,
    provenance: BotProvenance,
  ) {
    const bot = yield* bots.find(input.id);
    if (bot === null) return yield* new BotError({ message: "Bot not found.", botId: input.id });
    if (bot.homeThreadId !== null) {
      const shell = yield* threads.getThreadShell(bot.homeThreadId);
      if (shell !== null && shell.deletedAt === null) {
        return { bot, threadId: bot.homeThreadId, created: false };
      }
    }
    const projectId = yield* homeProject(bot.homeProjectId);
    const { threadId } = yield* threadLaunch.launch({
      commandId: input.commandId,
      projectId,
      title: homeTitle(bot),
      titleRenamed: true,
      modelSelection: input.modelSelection,
      runtimeMode: input.runtimeMode ?? DEFAULT_RUNTIME_MODE,
      interactionMode: input.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
      workspaceStrategy: { type: "root" },
      botId: bot.id,
      ...provenance,
    });
    return { bot: yield* bots.setHomeThread(bot.id, threadId), threadId, created: true };
  });

  const ensureHomeThread = (
    input: BotEnsureHomeThreadInput,
    provenance: BotProvenance = USER_FROM_WEB,
  ) =>
    homeLock
      .withPermits(1)(openHomeThread(input, provenance))
      .pipe(Effect.mapError(failWith("Could not open the bot's home chat.", input.id)));

  const ensureDefaultHomeThread = Effect.fn("BotThreads.ensureDefaultHomeThread")(function* (
    bot: Bot,
    commandId: CommandId,
  ) {
    const projectId = yield* homeProject(bot.homeProjectId);
    const project = Option.getOrNull(yield* projects.getShell(projectId));
    const modelSelection = defaultHomeModel(
      yield* serverSettings.getSettings,
      project,
      yield* providerRegistry.getProviders,
    );
    if (modelSelection === null) {
      return yield* new BotError({
        message: "Set up a provider first: the home chat needs a model.",
        botId: bot.id,
      });
    }
    return yield* ensureHomeThread({ id: bot.id, commandId, modelSelection }, FROM_SERVER);
  });

  // A bot without a home chat still works from the desktop, which opens one on demand.
  const withHomeThread = (bot: Bot, commandId: CommandId) =>
    ensureDefaultHomeThread(bot, commandId).pipe(
      Effect.map((result) => result.bot),
      Effect.catch((error) =>
        Effect.logWarning("Could not open a bot's home chat", {
          botId: bot.id,
          detail: error.message,
        }).pipe(Effect.as(bot)),
      ),
    );

  const create = Effect.fn("BotThreads.create")(function* (input: BotCreateInput) {
    const { bot } = yield* bots.create(input);
    return { bot: yield* withHomeThread(bot, CommandId.make(`bot-home:${bot.id}`)) };
  });

  const update = Effect.fn("BotThreads.update")(function* (input: BotUpdateInput) {
    const before = yield* bots.find(input.id);
    const { bot } = yield* bots.update(input);
    if (bot.homeThreadId === null) {
      return {
        bot: yield* withHomeThread(bot, CommandId.make(`bot-home:${bot.id}:${bot.updatedAt}`)),
      };
    }
    if (before !== null && homeTitle(before) !== homeTitle(bot)) {
      yield* threads
        .dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`bot-title:${bot.id}:${bot.updatedAt}`),
          threadId: bot.homeThreadId,
          title: homeTitle(bot),
        })
        .pipe(Effect.mapError(failWith("Could not rename the bot's home chat.", bot.id)));
    }
    return { bot };
  });

  const ensureAllHomeThreads = bots.list().pipe(
    Effect.flatMap(({ bots: all }) =>
      Effect.forEach(
        all,
        (bot) =>
          withHomeThread(bot, CommandId.make(`bot-home:${bot.id}:${bot.homeThreadId ?? "none"}`)),
        { discard: true },
      ),
    ),
    Effect.catch((error) =>
      Effect.logWarning("Could not list bots to open their home chats", { detail: error.message }),
    ),
    Effect.withSpan("BotThreads.ensureAllHomeThreads"),
  );

  /** Posts the message to the caller thread, then starts the bot under the run it joins. */
  const runMention = Effect.fn("BotThreads.runMention")(function* (input: {
    readonly bot: Bot;
    readonly caller: OrchestrationV2ThreadShell;
    readonly mention: BotMentionInput;
    readonly message: {
      readonly commandId: CommandId;
      readonly messageId: MessageId;
      readonly text: string;
      readonly modelSelection?: ModelSelection;
    };
    readonly provenance: BotProvenance;
  }) {
    const { bot, caller, mention, message, provenance } = input;
    const sent = yield* threads.sendToThread({
      projectId: caller.projectId,
      commandId: message.commandId,
      threadId: mention.threadId,
      messageId: message.messageId,
      text: `${message.text}\n\n(@${bot.slug} is doing this as a delegated task. Its result comes back to this thread.)`,
      attachments: [],
      ...(message.modelSelection === undefined ? {} : { modelSelection: message.modelSelection }),
      mode: "auto",
      ...provenance,
    });
    // A queued message runs later, so the task joins the run that is active now.
    const run =
      sent.delivery === "queued"
        ? ThreadManagementService.latestActiveRun(
            yield* threads.getThreadRecords(mention.threadId, ["runs"]),
          )
        : sent.run;
    if (run === undefined || run.rootNodeId === null) {
      return yield* new BotError({
        message: "The thread has no run for the bot to join. Send the message again.",
        botId: bot.id,
      });
    }
    return yield* threads.dispatch(
      mentionTask({
        mention,
        bot,
        caller,
        run: { id: run.id, rootNodeId: run.rootNodeId },
        provenance,
      }),
    );
  });

  const mention = Effect.fn("BotThreads.mention")(
    function* (input: BotMentionInput) {
      const bot = yield* bots.findBySlug(input.slug);
      if (bot === null) return yield* new BotError({ message: `No bot is named @${input.slug}.` });
      const caller = yield* threads.getThreadShell(input.threadId);
      if (caller === null || caller.deletedAt !== null) {
        return yield* new BotError({ message: "The thread is no longer available." });
      }
      yield* runMention({
        bot,
        caller,
        mention: input,
        message: {
          commandId: CommandId.make(`${input.commandId}:message`),
          messageId: MessageId.make(`message:bot-mention:${input.commandId}`),
          text: input.text,
        },
        provenance: USER_FROM_WEB,
      });
      return {
        botId: bot.id,
        childThreadId: IdAllocator.derive.delegatedTaskThread({ commandId: input.commandId }),
      };
    },
    (effect, input) => effect.pipe(Effect.mapError(failWith(`Could not start @${input.slug}.`))),
  );

  const routeMessage = Effect.fn("BotThreads.routeMessage")(
    function* (command: MessageDispatch) {
      const parsed = isPlainSend(command) ? leadingBotMention(command.text) : null;
      if (parsed === null) return null;
      const bot = yield* bots.findBySlug(parsed.slug);
      if (bot === null) return null;
      const caller = yield* threads.getThreadShell(command.threadId);
      // In a bot's own chats the mention is plain text to that bot.
      if (caller === null || caller.deletedAt !== null || caller.lineage.botId === bot.id) {
        return null;
      }
      return yield* runMention({
        bot,
        caller,
        mention: {
          commandId: CommandId.make(`${command.commandId}:bot-task`),
          threadId: command.threadId,
          slug: bot.slug,
          text: parsed.text,
        },
        message: {
          commandId: command.commandId,
          messageId: command.messageId,
          text: command.text,
          ...(command.modelSelection === undefined
            ? {}
            : { modelSelection: command.modelSelection }),
        },
        provenance: { createdBy: command.createdBy, creationSource: command.creationSource },
      });
    },
    (effect) => effect.pipe(Effect.mapError(failWith("Could not start the bot."))),
  );

  return BotThreads.of({
    ensureHomeThread,
    mention,
    create,
    update,
    ensureAllHomeThreads,
    routeMessage,
  });
});

export const layer = Layer.effect(BotThreads, make);
