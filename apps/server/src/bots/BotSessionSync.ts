import {
  BotError,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type ThreadId,
} from "@t3tools/contracts";
import type { HermesMessagesCursor } from "@t3tools/provider-hermes/sessions";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ImportedHistory from "../orchestration-v2/importedHistory.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import { forkParked } from "../serverActivation.ts";
import * as BotService from "./BotService.ts";

const SYNC_EVENT_PREFIX = "hermes-sync:v1";
const isBotError = Schema.is(BotError);
// Each remote check is an ssh round trip; a local one is one indexed read.
export const LOCAL_POLL_INTERVAL = Duration.seconds(5);
export const REMOTE_POLL_INTERVAL = Duration.seconds(12);
const CAUGHT_UP: HermesMessagesCursor = { afterId: Number.MAX_SAFE_INTEGER, afterTimestamp: 0 };

const ACTIVE_RUN_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "preparing",
  "starting",
  "running",
  "waiting",
]);
const SETTLED_RUN_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

type SyncRecords = Pick<
  OrchestrationV2ThreadProjection,
  "thread" | "providerThreads" | "runs" | "messages"
>;

const hasActiveRun = (records: Pick<SyncRecords, "runs">) =>
  records.runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status));

/** The bot and Hermes session a chat continues, or null for any other chat. */
const hermesBinding = (records: Pick<SyncRecords, "thread" | "providerThreads">) => {
  const botId = records.thread.lineage.botId;
  if (botId === undefined || records.thread.deletedAt !== null) return null;
  const nativeId = records.providerThreads.find(
    (thread) => thread.appThreadId === records.thread.id && thread.driver === "hermes",
  )?.nativeThreadRef?.nativeId;
  return nativeId == null ? null : { botId, nativeId };
};

/** Messages that arrived after a started run show after it: run-less items sort before every run. */
const latestStartedRun = (runs: ReadonlyArray<OrchestrationV2Run>) =>
  runs
    .filter((run) => SETTLED_RUN_STATUSES.has(run.status) && run.startedAt !== null)
    .reduce<OrchestrationV2Run | undefined>(
      (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
      undefined,
    );

/** A chat bound before marks existed: everything it shows predates its last message or run. */
const caughtUpAtSeconds = (records: Pick<SyncRecords, "messages" | "runs">) =>
  Math.max(
    0,
    ...records.messages.map((message) => DateTime.toEpochMillis(message.updatedAt)),
    ...records.runs.flatMap((run) =>
      run.completedAt === null ? [] : [DateTime.toEpochMillis(run.completedAt)],
    ),
  ) / 1000;

export class BotSessionSync extends Context.Service<
  BotSessionSync,
  {
    /**
     * Appends what Hermes stored in the chat's session since the chat last caught up: messages
     * sent from the Hermes app, Telegram or the CLI. Returns how many it appended.
     */
    readonly sync: (threadId: ThreadId) => Effect.Effect<number, BotError>;
    /** Counts every message Hermes stored so far as shown: after a full import or a THOR turn. */
    readonly markCaughtUp: (threadId: ThreadId) => Effect.Effect<void, BotError>;
    /** Keeps a bot chat in step with its Hermes session while the scope is open. */
    readonly watch: (threadId: ThreadId) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/bots/BotSessionSync") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const bots = yield* BotService.BotService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  // A watcher and an open of the same chat read and advance one mark.
  const syncLock = yield* KeyedLock.make<ThreadId>();
  const watchers = yield* FiberMap.make<ThreadId>();
  const viewers = new Map<ThreadId, number>();

  const readRecords = (threadId: ThreadId) =>
    projections.getThreadRecords(threadId, ["providerThreads", "runs"]);

  const readMark = (threadId: ThreadId) =>
    sql<{ readonly last_message_id: number }>`
      SELECT last_message_id FROM bot_hermes_sync_marks WHERE thread_id = ${threadId}
    `.pipe(Effect.map((rows) => rows[0]?.last_message_id ?? null));

  const writeMark = Effect.fn("BotSessionSync.writeMark")(function* (
    threadId: ThreadId,
    lastMessageId: number,
  ) {
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO bot_hermes_sync_marks (thread_id, last_message_id, updated_at)
      VALUES (${threadId}, ${lastMessageId}, ${now})
      ON CONFLICT (thread_id) DO UPDATE SET
        last_message_id = MAX(last_message_id, excluded.last_message_id),
        updated_at = excluded.updated_at
    `;
  });

  const appendMessages = Effect.fn("BotSessionSync.appendMessages")(function* (
    threadId: ThreadId,
    messages: ReadonlyArray<{
      readonly key: string;
      readonly role: ImportedHistory.ImportedHistoryMessage["role"];
      readonly text: string;
      readonly createdAt: string;
    }>,
  ) {
    return yield* threadCommands.withLock(
      threadId,
      Effect.gen(function* () {
        const records = yield* readRecords(threadId);
        // Its turn's session/load already gave Hermes these; it settles and marks them shown.
        if (hasActiveRun(records)) return false;
        const run = latestStartedRun(records.runs);
        yield* eventSink.write({
          events: messages.flatMap((message, index) =>
            ImportedHistory.importedMessageEvents({
              prefix: SYNC_EVENT_PREFIX,
              threadId,
              index,
              message,
              key: message.key,
              ...(run === undefined ? {} : { run: { runId: run.id, nodeId: run.rootNodeId } }),
            }),
          ),
        });
        return true;
      }),
    );
  });

  const sync = Effect.fn("BotSessionSync.sync")(
    function* (threadId: ThreadId) {
      return yield* syncLock.withLock(
        threadId,
        Effect.gen(function* () {
          const records = yield* readRecords(threadId);
          const binding = hermesBinding(records);
          if (
            binding === null ||
            hasActiveRun(records) ||
            // The first open still owes the whole history; it imports it and marks it shown.
            AgentSessionImporter.isNativeHistoryPending({
              historyOrigin: records.thread.historyOrigin,
              hasRun: records.runs.length > 0,
            })
          ) {
            return 0;
          }
          const mark = yield* readMark(threadId);
          const since = yield* bots.messagesSince(
            binding.botId,
            binding.nativeId,
            mark === null
              ? {
                  afterId: null,
                  afterTimestamp: caughtUpAtSeconds({
                    runs: records.runs,
                    messages: (yield* projections.getThreadRecords(threadId, ["messages"]))
                      .messages,
                  }),
                }
              : { afterId: mark, afterTimestamp: 0 },
          );
          if (since.maxId === null || since.maxId === mark) return 0;
          if (since.messages.length > 0 && !(yield* appendMessages(threadId, since.messages))) {
            return 0;
          }
          yield* writeMark(threadId, since.maxId);
          return since.messages.length;
        }),
      );
    },
    (effect) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isBotError(cause)
            ? cause
            : new BotError({ message: "Could not update the chat from Hermes.", cause }),
        ),
      ),
  );

  const markCaughtUp = Effect.fn("BotSessionSync.markCaughtUp")(
    function* (threadId: ThreadId) {
      yield* syncLock.withLock(
        threadId,
        Effect.gen(function* () {
          const binding = hermesBinding(
            yield* projections.getThreadRecords(threadId, ["providerThreads"]),
          );
          if (binding === null) return;
          const { maxId } = yield* bots.messagesSince(binding.botId, binding.nativeId, CAUGHT_UP);
          if (maxId !== null) yield* writeMark(threadId, maxId);
        }),
      );
    },
    (effect) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isBotError(cause)
            ? cause
            : new BotError({ message: "Could not read how far Hermes got.", cause }),
        ),
      ),
  );

  const poll = Effect.fn("BotSessionSync.poll")(function* (threadId: ThreadId) {
    const interval =
      (yield* bots.hermesHost.pipe(Effect.orElseSucceed(() => null))) === null
        ? LOCAL_POLL_INTERVAL
        : REMOTE_POLL_INTERVAL;
    while (true) {
      yield* sync(threadId).pipe(
        Effect.catch((error) =>
          Effect.logWarning("bots.hermes-sync.failed", { threadId, error: error.message }),
        ),
      );
      yield* Effect.sleep(interval);
    }
  });

  const watch = (threadId: ThreadId) =>
    Effect.acquireRelease(
      Effect.suspend(() => {
        const count = (viewers.get(threadId) ?? 0) + 1;
        viewers.set(threadId, count);
        return count === 1 ? FiberMap.run(watchers, threadId)(poll(threadId)) : Effect.void;
      }),
      () =>
        Effect.suspend(() => {
          const count = (viewers.get(threadId) ?? 1) - 1;
          if (count > 0) {
            viewers.set(threadId, count);
            return Effect.void;
          }
          viewers.delete(threadId);
          return FiberMap.remove(watchers, threadId);
        }),
    ).pipe(Effect.asVoid);

  return BotSessionSync.of({ sync, markCaughtUp, watch });
});

export const layer = Layer.effect(BotSessionSync, make);

/** After each THOR turn in a bot chat, counts the rows Hermes stored for it as shown. */
export const layerTurnReactor = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sessionSync = yield* BotSessionSync;
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "run.updated" && SETTLED_RUN_STATUSES.has(event.payload.status)
          ? sessionSync.markCaughtUp(event.threadId).pipe(
              Effect.catch((error) =>
                Effect.logWarning("bots.hermes-sync.mark-failed", {
                  threadId: event.threadId,
                  error: error.message,
                }),
              ),
            )
          : Effect.void,
      ),
    );
  }),
);
