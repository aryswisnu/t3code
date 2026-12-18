import {
  BotError,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  MessageId,
  type Bot,
  type BotEnsureHomeThreadInput,
  type BotEnsureHomeThreadResult,
  type BotMentionInput,
  type BotMentionResult,
  type OrchestrationV2Actor,
  type NodeId,
  type OrchestrationV2CreationSource,
  type OrchestrationV2ThreadShell,
  type ProjectId,
  type RunId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ProjectService from "../project/ProjectService.ts";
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

/** The task an `@bot` mention starts: a child of the caller's run, with the caller's model and modes. */
export const mentionTask = (input: {
  readonly mention: BotMentionInput;
  readonly bot: Pick<Bot, "id" | "name" | "avatar">;
  readonly caller: Pick<
    OrchestrationV2ThreadShell,
    "modelSelection" | "runtimeMode" | "interactionMode"
  >;
  readonly run: { readonly id: RunId; readonly rootNodeId: NodeId };
}) =>
  ({
    type: "delegated_task.request",
    ...USER_FROM_WEB,
    commandId: input.mention.commandId,
    parentThreadId: input.mention.threadId,
    parentRunId: input.run.id,
    parentNodeId: input.run.rootNodeId,
    task: input.mention.text,
    title: `${input.bot.avatar} ${input.bot.name}`,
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
  }
>()("t3/bots/BotThreads") {}

export const make = Effect.gen(function* () {
  const bots = yield* BotService.BotService;
  const projects = yield* ProjectService.ProjectService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threads = yield* ThreadManagementService.ThreadManagementService;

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

  const ensureHomeThread = Effect.fn("BotThreads.ensureHomeThread")(
    function* (input: BotEnsureHomeThreadInput, provenance: BotProvenance = USER_FROM_WEB) {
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
        title: `${bot.avatar} ${bot.name}`,
        titleRenamed: true,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode ?? DEFAULT_RUNTIME_MODE,
        interactionMode: input.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
        workspaceStrategy: { type: "root" },
        botId: bot.id,
        ...provenance,
      });
      return { bot: yield* bots.setHomeThread(bot.id, threadId), threadId, created: true };
    },
    (effect, input) =>
      effect.pipe(Effect.mapError(failWith("Could not open the bot's home chat.", input.id))),
  );

  const mention = Effect.fn("BotThreads.mention")(
    function* (input: BotMentionInput) {
      const bot = yield* bots.findBySlug(input.slug);
      if (bot === null) return yield* new BotError({ message: `No bot is named @${input.slug}.` });
      const caller = yield* threads.getThreadShell(input.threadId);
      if (caller === null || caller.deletedAt !== null) {
        return yield* new BotError({ message: "The thread is no longer available." });
      }
      const sent = yield* threads.sendToThread({
        projectId: caller.projectId,
        commandId: CommandId.make(`${input.commandId}:message`),
        threadId: input.threadId,
        messageId: MessageId.make(`message:bot-mention:${input.commandId}`),
        text: `${input.text}\n\n(@${bot.slug} is doing this as a delegated task. Its result comes back to this thread.)`,
        attachments: [],
        mode: "auto",
        ...USER_FROM_WEB,
      });
      // A queued message runs later, so the task joins the run that is active now.
      const run =
        sent.delivery === "queued"
          ? ThreadManagementService.latestActiveRun(
              yield* threads.getThreadRecords(input.threadId, ["runs"]),
            )
          : sent.run;
      if (run === undefined || run.rootNodeId === null) {
        return yield* new BotError({
          message: "The thread has no run for the bot to join. Send the message again.",
          botId: bot.id,
        });
      }
      yield* threads.dispatch(
        mentionTask({
          mention: input,
          bot,
          caller,
          run: { id: run.id, rootNodeId: run.rootNodeId },
        }),
      );
      return {
        botId: bot.id,
        childThreadId: IdAllocator.derive.delegatedTaskThread({ commandId: input.commandId }),
      };
    },
    (effect, input) => effect.pipe(Effect.mapError(failWith(`Could not start @${input.slug}.`))),
  );

  return BotThreads.of({ ensureHomeThread, mention });
});

export const layer = Layer.effect(BotThreads, make);
