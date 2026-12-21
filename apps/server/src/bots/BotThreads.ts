import {
  BotError,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  MessageId,
  type Bot,
  type BotChatResult,
  type BotId,
  type BotMentionInput,
  type BotMentionResult,
  type BotNewChatInput,
  type BotOpenSessionInput,
  type ModelSelection,
  type OrchestrationV2Actor,
  type NodeId,
  type OrchestrationV2Command,
  type OrchestrationV2CreationSource,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  ProviderDriverKind,
  type RunId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as BotService from "./BotService.ts";
import * as BotSessionSync from "./BotSessionSync.ts";

const isBotError = Schema.is(BotError);

const failWith =
  (message: string, botId?: BotId) =>
  (cause: unknown): BotError =>
    isBotError(cause)
      ? cause
      : new BotError({ message, ...(botId === undefined ? {} : { botId }), cause });

export interface BotProvenance {
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
}

const USER_FROM_WEB: BotProvenance = { createdBy: "user", creationSource: "web" };

// A chat stays usable when Hermes can't be read; the next open, send or poll catches it up.
const logSyncError = (error: BotError) =>
  Effect.logWarning("bots.hermes-sync.failed", { error: error.message });

type MessageDispatch = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;

/** A message that starts with `@slug`, then the task. Only a leading mention counts. */
export const leadingBotMention = (
  text: string,
): { readonly slug: string; readonly text: string } | null => {
  const match = /^\s*@([a-z0-9-]+)\s+([\s\S]*\S)\s*$/u.exec(text);
  return match === null ? null : { slug: match[1]!, text: match[2]! };
};

/** The bot's Hermes profile on a ready Hermes provider that lists it; null when Hermes can't run it. */
const HERMES_DRIVER = ProviderDriverKind.make("hermes");

export const hermesSelection = (
  providers: ReadonlyArray<ServerProvider>,
  bot: Pick<Bot, "id">,
): ModelSelection | null => {
  const hermes = providers.find(
    (provider) =>
      provider.driver === "hermes" &&
      provider.enabled &&
      provider.installed &&
      provider.status === "ready" &&
      provider.models.some((model) => model.slug === bot.id),
  );
  return hermes === undefined ? null : { instanceId: hermes.instanceId, model: bot.id };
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

/** The task an `@bot` mention starts: a child of the caller's run on the bot's profile, in the caller's modes. */
export const mentionTask = (input: {
  readonly mention: BotMentionInput;
  readonly bot: Pick<Bot, "id" | "name">;
  readonly modelSelection: ModelSelection;
  readonly caller: Pick<OrchestrationV2ThreadShell, "runtimeMode" | "interactionMode">;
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
    title: input.bot.name,
    modelSelection: input.modelSelection,
    runtimeMode: input.caller.runtimeMode,
    interactionMode: input.caller.interactionMode,
    completionWake: "always",
    botId: input.bot.id,
  }) as const;

export class BotThreads extends Context.Service<
  BotThreads,
  {
    /** A new chat on the bot's Hermes profile in the first project, so a new Hermes session. */
    readonly newChat: (input: BotNewChatInput) => Effect.Effect<BotChatResult, BotError>;
    /**
     * The chat that continues a Hermes session: the one bound to it, else a new chat that
     * loads the session and shows its history.
     */
    readonly openSession: (input: BotOpenSessionInput) => Effect.Effect<BotChatResult, BotError>;
    /** Posts the text to the caller thread and runs the bot there as a delegated task. */
    readonly mention: (input: BotMentionInput) => Effect.Effect<BotMentionResult, BotError>;
    /**
     * Runs a plain `@slug task` message from any client as a mention of that bot. Null when the
     * message is not one, or Hermes can't run the bot, so it takes its normal turn.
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
  const sessionImporter = yield* AgentSessionImporter.AgentSessionImporter;
  const sessionSync = yield* BotSessionSync.BotSessionSync;
  // One chat per Hermes session, even when two clients open it at once.
  const sessionLock = yield* KeyedLock.make<string>();

  const firstProject = Effect.fn("BotThreads.firstProject")(function* () {
    const shells = yield* projects.listShells();
    const first = shells.find((project) => project.archivedAt == null);
    if (first === undefined) {
      return yield* new BotError({ message: "Add a project first: a bot's chats need one." });
    }
    return first;
  });

  const requireBot = Effect.fn("BotThreads.requireBot")(function* (id: BotId) {
    const bot = yield* bots.find(id);
    if (bot === null) return yield* new BotError({ message: "Bot not found.", botId: id });
    return bot;
  });

  // Hermes' model list is cached from its last check; a profile made since needs a fresh one.
  const currentHermesSelection = Effect.fn("BotThreads.currentHermesSelection")(function* (
    bot: Bot,
  ) {
    const cached = hermesSelection(yield* providerRegistry.getProviders, bot);
    if (cached !== null) return cached;
    return hermesSelection(yield* providerRegistry.refresh(HERMES_DRIVER), bot);
  });

  const requireHermes = Effect.fn("BotThreads.requireHermes")(function* (bot: Bot) {
    const selection = yield* currentHermesSelection(bot);
    if (selection === null) {
      return yield* new BotError({
        message: `Hermes can't run @${bot.slug}. Install Hermes Agent and check it in Settings.`,
        botId: bot.id,
      });
    }
    return selection;
  });

  const launchChat = (input: {
    readonly bot: Bot;
    readonly commandId: CommandId;
    readonly modelSelection: ModelSelection;
    readonly projectId: ProjectId;
    readonly title: string;
    readonly importedSessionId?: string;
  }) =>
    threadLaunch.launch({
      commandId: input.commandId,
      projectId: input.projectId,
      title: input.title,
      ...(input.importedSessionId === undefined ? {} : { titleRenamed: true }),
      modelSelection: input.modelSelection,
      runtimeMode: DEFAULT_RUNTIME_MODE,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      workspaceStrategy: { type: "root" },
      ...(input.importedSessionId === undefined
        ? {}
        : {
            importedNativeThread: {
              ref: { driver: HERMES_DRIVER, nativeId: input.importedSessionId, strength: "strong" },
              metadata: { itemIdentityVersion: 2 },
            },
          }),
      botId: input.bot.id,
      ...USER_FROM_WEB,
    });

  const newChat = Effect.fn("BotThreads.newChat")(
    function* (input: BotNewChatInput) {
      const bot = yield* requireBot(input.id);
      const modelSelection = yield* requireHermes(bot);
      const project = yield* firstProject();
      const { threadId } = yield* launchChat({
        bot,
        commandId: input.commandId,
        modelSelection,
        projectId: project.id,
        title: bot.name,
      });
      return { threadId };
    },
    (effect, input) =>
      effect.pipe(Effect.mapError(failWith("Could not start a chat with the bot.", input.id))),
  );

  const openSession = Effect.fn("BotThreads.openSession")(
    function* (input: BotOpenSessionInput) {
      const bot = yield* requireBot(input.id);
      const findSession = bots.findSession(bot.id, input.hermesSessionId).pipe(
        Effect.filterOrFail(
          (session) => session !== null,
          () => new BotError({ message: "Hermes no longer lists this session.", botId: bot.id }),
        ),
      );
      const listed = yield* findSession;
      // Copying a long history takes a while, so only opens of the same session wait.
      return yield* sessionLock.withLock(
        `${bot.id}\n${listed.lineageIds[0]}`,
        Effect.gen(function* () {
          const session = yield* findSession;
          if (session.threadId !== null) {
            const shell = yield* threads.getThreadShell(session.threadId);
            const owner =
              shell === null ? Option.none() : yield* projects.getShell(shell.projectId);
            // A chat whose history copy failed gets it on the next open.
            if (
              shell !== null &&
              Option.isSome(owner) &&
              AgentSessionImporter.isNativeHistoryPending({
                historyOrigin: shell.historyOrigin,
                hasRun: shell.latestRunId !== null,
              })
            ) {
              yield* sessionImporter.importNativeHistory({
                threadId: session.threadId,
                workspaceRoot: owner.value.workspaceRoot,
              });
              yield* sessionSync.markCaughtUp(session.threadId).pipe(Effect.catch(logSyncError));
            }
            // A reopen reuses the chat; this brings in what reached Hermes from elsewhere.
            yield* sessionSync.sync(session.threadId).pipe(Effect.catch(logSyncError));
            return { threadId: session.threadId };
          }
          const project = yield* firstProject();
          const modelSelection = yield* requireHermes(bot);
          const { threadId } = yield* launchChat({
            bot,
            commandId: input.commandId,
            modelSelection,
            projectId: project.id,
            title: session.title ?? bot.name,
            importedSessionId: session.id,
          });
          // Loading the session replays its history to the adapter only; this copies it into the chat.
          yield* sessionImporter.importNativeHistory({
            threadId,
            workspaceRoot: project.workspaceRoot,
          });
          yield* sessionSync.markCaughtUp(threadId).pipe(Effect.catch(logSyncError));
          return { threadId };
        }),
      );
    },
    (effect, input) =>
      effect.pipe(Effect.mapError(failWith("Could not open the Hermes session.", input.id))),
  );

  /** Posts the message to the caller thread, then starts the bot under the run it joins. */
  const runMention = Effect.fn("BotThreads.runMention")(function* (input: {
    readonly bot: Bot;
    readonly modelSelection: ModelSelection;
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
        modelSelection: input.modelSelection,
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
      const modelSelection = yield* requireHermes(bot);
      const caller = yield* threads.getThreadShell(input.threadId);
      if (caller === null || caller.deletedAt !== null) {
        return yield* new BotError({ message: "The thread is no longer available." });
      }
      yield* runMention({
        bot,
        modelSelection,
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
      if (parsed === null) {
        // A bot chat shows what reached its Hermes session elsewhere before the new turn.
        const shell = yield* threads.getThreadShell(command.threadId);
        if (shell?.lineage.botId !== undefined) {
          yield* sessionSync.sync(command.threadId).pipe(Effect.catch(logSyncError));
        }
        return null;
      }
      const bot = yield* bots.findBySlug(parsed.slug);
      if (bot === null) return null;
      const modelSelection = yield* currentHermesSelection(bot);
      if (modelSelection === null) return null;
      const caller = yield* threads.getThreadShell(command.threadId);
      // In a bot's own chats the mention is plain text to that bot.
      if (caller === null || caller.deletedAt !== null || caller.lineage.botId === bot.id) {
        return null;
      }
      return yield* runMention({
        bot,
        modelSelection,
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
    newChat,
    openSession,
    mention,
    routeMessage,
  });
});

export const layer = Layer.effect(BotThreads, make);
