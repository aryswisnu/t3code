import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  BotId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";
import * as NodeSqlite from "node:sqlite";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotService from "./BotService.ts";
import * as BotSessionSync from "./BotSessionSync.ts";

const PROFILE = "researcher";
const SESSION = "hermes-session";
const threadId = ThreadId.make("bot-thread");
const hermes = ProviderInstanceId.make("hermes");
const start = DateTime.makeUnsafe("2026-12-21T04:00:00.000Z");
const seconds = (offset: number) => DateTime.toEpochMillis(start) / 1000 + offset;

// A fake Hermes root with the bot's profile and a state.db; the real ~/.hermes is never read.
const hermesHome = Layer.effect(
  HostProcess.Environment,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-sync-hermes-" });
    const profile = path.join(root, "profiles", PROFILE);
    yield* fs.makeDirectory(profile, { recursive: true });
    yield* fs.writeFileString(path.join(profile, "SOUL.md"), "soul");
    const db = new NodeSqlite.DatabaseSync(path.join(profile, "state.db"));
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, model_config TEXT, parent_session_id TEXT, end_reason TEXT
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL,
        content TEXT, timestamp REAL NOT NULL, reasoning TEXT, reasoning_content TEXT,
        active INTEGER NOT NULL DEFAULT 1, compacted INTEGER NOT NULL DEFAULT 0,
        _compressed_summary INTEGER NOT NULL DEFAULT 0, display_identity BLOB, message_uid TEXT
      );
      INSERT INTO sessions VALUES ('${SESSION}', NULL, NULL, NULL);
    `);
    db.close();
    return { HERMES_HOME: root };
  }),
);

/** Hermes storing messages, as its phone app, Telegram or a THOR turn makes it. */
const hermesStores = (
  rows: ReadonlyArray<{
    readonly role: "user" | "assistant" | "tool";
    readonly content: string;
    readonly at: number;
    readonly reasoning?: string;
  }>,
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const { HERMES_HOME: root } = yield* HostProcess.Environment;
    const db = new NodeSqlite.DatabaseSync(path.join(root!, "profiles", PROFILE, "state.db"));
    const insert = db.prepare(
      "INSERT INTO messages (session_id, role, content, timestamp, reasoning_content) VALUES (?, ?, ?, ?, ?)",
    );
    for (const row of rows)
      insert.run(SESSION, row.role, row.content, row.at, row.reasoning ?? null);
    db.close();
  });

/** Each batch the event store commits, so a test can wait for a watcher's write. */
class Committed extends Context.Service<Committed, Queue.Queue<unknown>>()(
  "t3/bots/BotSessionSync.test/Committed",
) {}

const committedEvents = Layer.effect(Committed, Queue.unbounded<unknown>());

const recordingEventStore = Layer.effect(
  EventStore.EventStoreV2,
  Effect.gen(function* () {
    const events = yield* EventStore.EventStoreV2;
    const committed = yield* Committed;
    return EventStore.EventStoreV2.of({
      ...events,
      publishCommitted: (batch) =>
        events.publishCommitted(batch).pipe(Effect.andThen(Queue.offer(committed, batch))),
    });
  }),
).pipe(Layer.provide(EventStore.layer));

const stores = Layer.mergeAll(
  recordingEventStore,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
).pipe(Layer.provideMerge(committedEvents), Layer.provideMerge(SqlitePersistence.layerMemory));

const layer = BotSessionSync.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      EventSink.layer.pipe(Layer.provide(stores)),
      ThreadCommandExecutor.layer,
      BotService.layer.pipe(
        Layer.provide(Layer.mergeAll(hermesHome, ServerSettings.ServerSettingsService.layerTest())),
      ),
    ),
  ),
  Layer.provideMerge(stores),
  Layer.provideMerge(hermesHome),
  Layer.provideMerge(NodeServices.layer),
);

const providerThreadId = ProviderThreadId.make("provider-thread-hermes");

const run = (status: OrchestrationV2Run["status"]): OrchestrationV2Run => ({
  id: RunId.make("run-thor"),
  threadId,
  ordinal: 1,
  providerInstanceId: hermes,
  modelSelection: { instanceId: hermes, model: PROFILE },
  providerThreadId,
  userMessageId: MessageId.make("message-thor"),
  rootNodeId: NodeId.make("node-thor"),
  activeAttemptId: null,
  status,
  requestedAt: start,
  startedAt: start,
  completedAt: status === "running" ? null : start,
  checkpointId: null,
  contextHandoffId: null,
});

/** A bot chat bound to the Hermes session whose history it already imported. */
const seedBoundChat = Effect.gen(function* () {
  const sink = yield* EventSink.EventSinkV2;
  const driver = ProviderDriverKind.make("hermes");
  yield* sink.write({
    events: [
      {
        id: EventId.make("bot-thread:created"),
        type: "thread.created",
        threadId,
        occurredAt: start,
        payload: {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project"),
          title: "Researcher",
          providerInstanceId: hermes,
          modelSelection: { instanceId: hermes, model: PROFILE },
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: providerThreadId,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: threadId,
            botId: BotId.make(PROFILE),
          },
          forkedFrom: null,
          historyOrigin: "v1_import",
          createdAt: start,
          updatedAt: start,
          archivedAt: null,
          deletedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
        },
      },
      {
        id: EventId.make("bot-thread:provider"),
        type: "provider-thread.updated",
        threadId,
        occurredAt: start,
        payload: {
          id: providerThreadId,
          driver,
          providerInstanceId: hermes,
          providerSessionId: null,
          appThreadId: threadId,
          ownerNodeId: null,
          nativeThreadRef: { driver, nativeId: SESSION, strength: "strong" },
          nativeConversationHeadRef: null,
          status: "idle",
          firstRunOrdinal: 1,
          lastRunOrdinal: 1,
          handoffIds: [],
          forkedFrom: null,
          createdAt: start,
          updatedAt: start,
        },
      },
    ],
  });
});

const writeRun = (status: OrchestrationV2Run["status"]) =>
  Effect.gen(function* () {
    const sink = yield* EventSink.EventSinkV2;
    yield* sink.write({
      events: [
        {
          id: EventId.make(`run-thor:${status}`),
          type: "run.updated",
          threadId,
          runId: RunId.make("run-thor"),
          occurredAt: start,
          payload: run(status),
        },
      ],
    });
  });

/** The chat's timeline: role and text of each item, in display order. */
const timeline = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"]);
  return turnItems
    .toSorted((a, b) => a.ordinal - b.ordinal)
    .flatMap((item) =>
      item.type === "user_message" || item.type === "assistant_message" || item.type === "reasoning"
        ? [[item.type, item.text, item.runId] as const]
        : [],
    );
});

describe("BotSessionSync", () => {
  it.effect("appends only what Hermes stored after the chat caught up, once", () =>
    Effect.gen(function* () {
      const sessionSync = yield* BotSessionSync.BotSessionSync;
      yield* seedBoundChat;
      yield* hermesStores([
        { role: "user", content: "imported question", at: seconds(1) },
        { role: "assistant", content: "imported answer", at: seconds(2) },
      ]);
      // The first open imported this history through session/load.
      yield* sessionSync.markCaughtUp(threadId);
      assert.strictEqual(yield* sessionSync.sync(threadId), 0);

      yield* hermesStores([
        { role: "user", content: "from the phone", at: seconds(60) },
        { role: "assistant", content: "tool call", at: seconds(61) },
        { role: "tool", content: "{}", at: seconds(62) },
        { role: "assistant", content: "phone answer", at: seconds(63), reasoning: "thinking" },
      ]);
      assert.strictEqual(yield* sessionSync.sync(threadId), 4);
      assert.strictEqual(yield* sessionSync.sync(threadId), 0);
      yield* hermesStores([{ role: "user", content: "from telegram", at: seconds(90) }]);
      assert.strictEqual(yield* sessionSync.sync(threadId), 1);
      assert.deepStrictEqual(yield* timeline, [
        ["user_message", "from the phone", null],
        ["assistant_message", "tool call", null],
        ["reasoning", "thinking", null],
        ["assistant_message", "phone answer", null],
        ["user_message", "from telegram", null],
      ]);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("never copies a THOR turn's own rows, and shows later ones after that turn", () =>
    Effect.gen(function* () {
      const sessionSync = yield* BotSessionSync.BotSessionSync;
      yield* seedBoundChat;
      yield* sessionSync.markCaughtUp(threadId);
      yield* writeRun("running");
      // Hermes stores the THOR turn as it runs; no sync touches a chat mid-turn.
      yield* hermesStores([
        { role: "user", content: "asked in THOR", at: seconds(10) },
        { role: "assistant", content: "answered in THOR", at: seconds(11) },
      ]);
      assert.strictEqual(yield* sessionSync.sync(threadId), 0);
      yield* writeRun("completed");
      yield* sessionSync.markCaughtUp(threadId);
      assert.strictEqual(yield* sessionSync.sync(threadId), 0);

      yield* hermesStores([{ role: "user", content: "from the phone", at: seconds(30) }]);
      assert.strictEqual(yield* sessionSync.sync(threadId), 1);
      assert.deepStrictEqual(yield* timeline, [
        ["user_message", "from the phone", RunId.make("run-thor")],
      ]);
      // Run-less items sort before every run; this one sorts within the THOR turn's range.
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const { turnItems } = yield* projections.getThreadRecords(threadId, ["turnItems"]);
      assert.isAtLeast(turnItems[0]!.ordinal, 1_000_000);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("catches up a chat bound before marks existed from its newest message", () =>
    Effect.gen(function* () {
      const sessionSync = yield* BotSessionSync.BotSessionSync;
      yield* seedBoundChat;
      const sink = yield* EventSink.EventSinkV2;
      // The import copied the history; its newest message is the last one Hermes had.
      yield* sink.write({
        events: [
          {
            id: EventId.make("imported-message"),
            type: "message.updated",
            threadId,
            occurredAt: start,
            payload: {
              createdBy: "agent",
              creationSource: "server",
              id: MessageId.make("imported-message"),
              threadId,
              runId: null,
              nodeId: null,
              role: "assistant",
              text: "imported answer",
              attachments: [],
              streaming: false,
              createdAt: DateTime.makeUnsafe(seconds(5) * 1000),
              updatedAt: DateTime.makeUnsafe(seconds(5) * 1000),
            },
          },
        ],
      });
      yield* hermesStores([
        { role: "assistant", content: "imported answer", at: seconds(5) },
        { role: "user", content: "from the phone", at: seconds(56) },
      ]);
      assert.strictEqual(yield* sessionSync.sync(threadId), 1);
      assert.strictEqual(yield* sessionSync.sync(threadId), 0);
    }).pipe(Effect.provide(layer)),
  );

  it.effect(
    "watches a viewed chat on the poll interval and stops when the last viewer leaves",
    () =>
      Effect.gen(function* () {
        const sessionSync = yield* BotSessionSync.BotSessionSync;
        yield* seedBoundChat;
        yield* sessionSync.markCaughtUp(threadId);
        const committed = yield* Committed;
        yield* Queue.clear(committed);

        const first = yield* Scope.make();
        const second = yield* Scope.make();
        yield* sessionSync.watch(threadId).pipe(Scope.provide(first));
        yield* sessionSync.watch(threadId).pipe(Scope.provide(second));
        yield* hermesStores([{ role: "user", content: "one", at: seconds(10) }]);
        yield* TestClock.adjust(BotSessionSync.LOCAL_POLL_INTERVAL);
        yield* Queue.take(committed);
        // Waits for the watcher's sync to finish, so it sleeps before the clock moves again.
        assert.strictEqual(yield* sessionSync.sync(threadId), 0);

        yield* Scope.close(first, Exit.void);
        yield* hermesStores([{ role: "user", content: "two", at: seconds(20) }]);
        yield* TestClock.adjust(BotSessionSync.LOCAL_POLL_INTERVAL);
        yield* Queue.take(committed);
        assert.strictEqual(yield* sessionSync.sync(threadId), 0);
        assert.deepStrictEqual(
          (yield* timeline).map(([, text]) => text),
          ["one", "two"],
        );

        yield* Scope.close(second, Exit.void);
        yield* hermesStores([{ role: "user", content: "three", at: seconds(30) }]);
        yield* TestClock.adjust(BotSessionSync.LOCAL_POLL_INTERVAL);
        // No watcher took it: the next sync still finds it.
        assert.strictEqual(yield* sessionSync.sync(threadId), 1);
      }).pipe(Effect.provide(layer)),
  );
});
