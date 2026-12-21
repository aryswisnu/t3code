import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeSqlite from "node:sqlite";

import { hermesProfileHome, readHermesMessagesSince, readHermesSessions } from "./sessions.ts";

interface Row {
  readonly id: string;
  readonly source?: string;
  readonly created_source?: string | null;
  readonly model_config?: string | null;
  readonly parent_session_id?: string | null;
  readonly started_at: number;
  readonly end_reason?: string | null;
  readonly message_count?: number;
  readonly title?: string | null;
  readonly last_activity_at?: number | null;
  readonly archived?: number;
  readonly auto_archived?: number;
  readonly hidden?: number;
}

// The columns Hermes' state.db has that the reader uses, under their real names.
const makeStateDb = (file: string, rows: ReadonlyArray<Row>, messages: ReadonlyArray<unknown[]>) =>
  Effect.sync(() => {
    const db = new NodeSqlite.DatabaseSync(file);
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, source TEXT NOT NULL, created_source TEXT, model_config TEXT,
        parent_session_id TEXT, started_at REAL NOT NULL, ended_at REAL, end_reason TEXT,
        message_count INTEGER DEFAULT 0, title TEXT, last_activity_at REAL,
        archived INTEGER NOT NULL DEFAULT 0, auto_archived INTEGER NOT NULL DEFAULT 0,
        hidden INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL,
        content TEXT, timestamp REAL NOT NULL
      );
    `);
    const insert = db.prepare(
      `INSERT INTO sessions (id, source, created_source, model_config, parent_session_id,
         started_at, end_reason, message_count, title, last_activity_at, archived, auto_archived,
         hidden)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const row of rows) {
      insert.run(
        row.id,
        row.source ?? "cli",
        row.created_source ?? null,
        row.model_config ?? null,
        row.parent_session_id ?? null,
        row.started_at,
        row.end_reason ?? null,
        row.message_count ?? 2,
        row.title ?? null,
        row.last_activity_at ?? null,
        row.archived ?? 0,
        row.auto_archived ?? 0,
        row.hidden ?? 0,
      );
    }
    const insertMessage = db.prepare(
      "INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)",
    );
    for (const message of messages)
      insertMessage.run(...(message as [string, string, string, number]));
    db.close();
  });

const withStateDb = (rows: ReadonlyArray<Row>, messages: ReadonlyArray<unknown[]> = []) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-hermes-sessions-" });
    const file = path.join(dir, "state.db");
    yield* makeStateDb(file, rows, messages);
    return file;
  });

describe("readHermesSessions", () => {
  it.effect(
    "lists what `hermes sessions list` lists: human chats with messages, newest first",
    () =>
      Effect.gen(function* () {
        const file = yield* withStateDb([
          { id: "telegram", source: "telegram", title: "Groceries", started_at: 100 },
          { id: "cli", source: "cli", title: "Refactor", started_at: 300 },
          { id: "app", source: "local", created_source: "desktop", title: "App", started_at: 200 },
          // Automated surfaces and empty or put-away rows stay out, as in Hermes' default list.
          ...["cron", "webhook", "push", "kanban", "tool", "oneshot"].map((source, index) => ({
            id: source,
            source,
            started_at: 400 + index,
          })),
          { id: "subagent", source: "subagent", started_at: 500 },
          { id: "worker", source: "cli", created_source: "subagent", started_at: 501 },
          {
            id: "delegate",
            source: "cli",
            parent_session_id: "cli",
            model_config: JSON.stringify({ _delegate_from: "cli" }),
            started_at: 502,
          },
          { id: "empty", source: "cli", message_count: 0, started_at: 503 },
          { id: "archived", source: "cli", archived: 1, started_at: 504 },
          { id: "hidden", source: "cli", hidden: 1, started_at: 505 },
          { id: "bad-config", source: "cli", model_config: "not json", started_at: 50 },
        ]);
        const sessions = yield* readHermesSessions(file);
        assert.deepStrictEqual(
          sessions.map((session) => [session.id, session.source, session.title]),
          [
            ["cli", "cli", "Refactor"],
            ["app", "desktop", "App"],
            ["telegram", "telegram", "Groceries"],
            ["bad-config", "cli", null],
          ],
        );
        assert.deepStrictEqual(
          (yield* readHermesSessions(file, { limit: 2 })).map((session) => session.id),
          ["cli", "app"],
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("shows a compressed lineage once, under its tip, titled and timed like Hermes", () =>
    Effect.gen(function* () {
      const file = yield* withStateDb(
        [
          {
            id: "root",
            source: "telegram",
            title: "Trip plan",
            end_reason: "compression",
            started_at: 10,
            message_count: 40,
          },
          {
            id: "middle",
            source: "telegram",
            parent_session_id: "root",
            end_reason: "compression",
            title: "Trip plan #2",
            started_at: 20,
          },
          {
            id: "tip",
            source: "telegram",
            parent_session_id: "middle",
            started_at: 30,
            message_count: 3,
          },
          // A branch is its own conversation, even with a parent.
          {
            id: "branch",
            source: "cli",
            parent_session_id: "root",
            model_config: JSON.stringify({ _branched_from: "root" }),
            title: "Branch",
            started_at: 15,
          },
          { id: "older", source: "cli", started_at: 25, last_activity_at: 26 },
        ],
        [
          ["root", "user", "Plan a trip to Japan", 11],
          ["tip", "assistant", "Booked", 90],
        ],
      );
      const sessions = yield* readHermesSessions(file);
      assert.deepStrictEqual(sessions[0], {
        id: "tip",
        lineageIds: ["root", "middle", "tip"],
        title: "Trip plan #2",
        source: "telegram",
        lastActiveAt: 90,
        messageCount: 3,
        isMain: false,
      });
      assert.deepStrictEqual(
        sessions.map((session) => session.id),
        ["tip", "older", "branch"],
      );
      // An id from anywhere in the lineage finds it.
      assert.deepStrictEqual(
        (yield* readHermesSessions(file, { id: "middle" })).map((session) => session.id),
        ["tip"],
      );
      assert.deepStrictEqual(yield* readHermesSessions(file, { id: "missing" }), []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("pins the bot's hidden Bot Chat first, under its compression tip", () =>
    Effect.gen(function* () {
      const file = yield* withStateDb([
        { id: "recent", title: "Recent", started_at: 900 },
        {
          id: "bot-chat",
          source: "local",
          created_source: "desktop",
          title: "Bot Chat",
          end_reason: "compression",
          hidden: 1,
          started_at: 10,
          message_count: 200,
        },
        // Its continuation, stored hidden and visible-titled alike, is the row Hermes resumes.
        {
          id: "bot-chat-tip",
          source: "local",
          parent_session_id: "bot-chat",
          title: "Bot Chat #2",
          hidden: 1,
          started_at: 20,
          last_activity_at: 30,
          message_count: 20,
        },
        // Bot-to-bot handoff plumbing stays hidden: a second "Bot Chat" (no UNIQUE index here)
        // loses to the first row, as Hermes' exact-title lookup does, and Agent Inbox is not it.
        { id: "handoff", source: "local", title: "Bot Chat", hidden: 1, started_at: 950 },
        { id: "inbox", source: "local", title: "Agent Inbox", hidden: 1, started_at: 960 },
      ]);
      const sessions = yield* readHermesSessions(file, { limit: 2 });
      assert.deepStrictEqual(sessions, [
        {
          id: "bot-chat-tip",
          lineageIds: ["bot-chat", "bot-chat-tip"],
          title: "Bot Chat #2",
          source: "desktop",
          lastActiveAt: 30,
          messageCount: 20,
          isMain: true,
        },
        {
          id: "recent",
          lineageIds: ["recent"],
          title: "Recent",
          source: "cli",
          lastActiveAt: 900,
          messageCount: 2,
          isMain: false,
        },
      ]);
      assert.deepStrictEqual(
        (yield* readHermesSessions(file)).map((session) => session.id),
        ["bot-chat-tip", "recent"],
      );
      // bots.openSession finds it by any lineage id.
      assert.deepStrictEqual(
        (yield* readHermesSessions(file, { id: "bot-chat" })).map((session) => session.id),
        ["bot-chat-tip"],
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("lists no main chat once the Bot Chat is retired or absent", () =>
    Effect.gen(function* () {
      const chat = { id: "bot-chat", source: "local", title: "Bot Chat", hidden: 1 };
      const list = (rows: ReadonlyArray<Row>) =>
        withStateDb(rows).pipe(
          Effect.flatMap((file) => readHermesSessions(file)),
          Effect.map((sessions) => sessions.map((session) => [session.id, session.isMain])),
        );
      assert.deepStrictEqual(yield* list([{ id: "other", started_at: 1 }]), [["other", false]]);
      // titles.py `bot_chat_title_released`: deliberately archived frees the name...
      assert.deepStrictEqual(yield* list([{ ...chat, archived: 1, started_at: 1 }]), []);
      // ...but an idle sweep's archive, or a recoverable reap on its tip, keeps it the main chat.
      assert.deepStrictEqual(
        yield* list([{ ...chat, archived: 1, auto_archived: 1, started_at: 1 }]),
        [["bot-chat", true]],
      );
      assert.deepStrictEqual(
        yield* list([{ ...chat, archived: 1, end_reason: "agent_close", started_at: 1 }]),
        [["bot-chat", true]],
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("titles an untitled session by its first user message", () =>
    Effect.gen(function* () {
      const file = yield* withStateDb(
        [{ id: "untitled", started_at: 1 }],
        [
          ["untitled", "assistant", "Hello", 2],
          ["untitled", "user", "   ", 3],
          ["untitled", "user", `  Fix the build\nthen deploy ${"x".repeat(200)}`, 4],
        ],
      );
      const [session] = yield* readHermesSessions(file);
      assert.strictEqual(session?.title, `Fix the build then deploy ${"x".repeat(54)}`);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("has no sessions while the profile has no state.db", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-hermes-sessions-" });
      assert.deepStrictEqual(yield* readHermesSessions(`${dir}/state.db`), []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("hermesProfileHome", () => {
  it.effect("is the root for the default profile and its folder for a named one", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* hermesProfileHome("/h", "default"), "/h");
      assert.strictEqual(
        yield* hermesProfileHome("/h", "cto-assistant"),
        "/h/profiles/cto-assistant",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

const at = (seconds: number) => DateTime.formatIso(DateTime.makeUnsafe(seconds * 1000));

// The messages columns the incremental reader uses, under their real names.
const makeMessagesDb = (file: string) =>
  Effect.sync(() => {
    const db = new NodeSqlite.DatabaseSync(file);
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
      INSERT INTO sessions VALUES ('root', NULL, NULL, 'compression');
      INSERT INTO sessions VALUES ('tip', NULL, 'root', NULL);
      INSERT INTO sessions VALUES ('branch', '{"_branched_from":"root"}', 'root', NULL);
    `);
    const insert = db.prepare(
      `INSERT INTO messages (session_id, role, content, timestamp, reasoning_content, active,
         compacted, _compressed_summary, display_identity, message_uid)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const rows: ReadonlyArray<unknown[]> = [
      ["root", "user", "hello", 100, null, 1, 0, 0, "u1", "uid-1"],
      ["root", "assistant", "hi", 101, "thinking", 1, 0, 0, "a1", "uid-2"],
      ["root", "tool", "{}", 102, null, 1, 0, 0, null, null],
      // The compression continuation starts with a summary and copies of kept messages.
      [
        "tip",
        "user",
        "[CONTEXT COMPACTION — REFERENCE ONLY] earlier turns",
        200,
        null,
        1,
        0,
        0,
        null,
        null,
      ],
      ["tip", "assistant", "hi", 200, null, 1, 0, 0, null, null],
      ["branch", "user", "elsewhere", 201, null, 1, 0, 0, null, null],
      [
        "tip",
        "user",
        '[{"type":"text","text":"from the phone"}]',
        210,
        null,
        1,
        0,
        0,
        "u2",
        "uid-3",
      ],
      ["tip", "assistant", "", 211, "only thoughts", 1, 0, 0, "a2", "uid-4"],
      ["tip", "assistant", "summary", 212, null, 1, 0, 1, null, null],
      // In-place compaction re-inserts a kept message under its display identity.
      ["tip", "user", "from the phone", 213, null, 1, 0, 0, "u2", "uid-5"],
      ["tip", "assistant", "rewound", 214, null, 0, 0, 0, "a3", "uid-6"],
      ["tip", "assistant", "answer", 215, null, 1, 0, 0, "a4", "uid-7"],
    ];
    for (const row of rows) insert.run(...(row as [string]));
    db.close();
  });

describe("readHermesMessagesSince", () => {
  it.effect("reads the lineage's new messages once each, as session/load replays them", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-hermes-messages-" });
      const file = path.join(dir, "state.db");
      yield* makeMessagesDb(file);
      const since = yield* readHermesMessagesSince(file, "root", {
        afterId: 3,
        afterTimestamp: 0,
      });
      assert.deepStrictEqual(since, {
        maxId: 12,
        messages: [
          {
            key: "7",
            role: "user",
            text: "from the phone",
            createdAt: at(210),
          },
          {
            key: "8-reasoning",
            role: "reasoning",
            text: "only thoughts",
            createdAt: at(211),
          },
          { key: "12", role: "assistant", text: "answer", createdAt: at(215) },
        ],
      });
      assert.deepStrictEqual(
        yield* readHermesMessagesSince(file, "root", { afterId: null, afterTimestamp: 214 }),
        { maxId: 12, messages: since.messages.slice(2) },
      );
      assert.deepStrictEqual(
        (yield* readHermesMessagesSince(file, "root", {
          afterId: null,
          afterTimestamp: 0,
        })).messages
          .slice(0, 3)
          .map((message) => [message.key, message.role, message.text]),
        [
          ["1", "user", "hello"],
          ["2-reasoning", "reasoning", "thinking"],
          ["2", "assistant", "hi"],
        ],
      );
      assert.deepStrictEqual(
        yield* readHermesMessagesSince(file, "root", { afterId: 12, afterTimestamp: 0 }),
        { maxId: 12, messages: [] },
      );
      const db = new NodeSqlite.DatabaseSync(file);
      db.exec(
        "INSERT INTO messages (session_id, role, content, timestamp) SELECT session_id, role, content, timestamp + 100 FROM messages; DELETE FROM messages WHERE id <= 12;",
      );
      db.close();
      assert.deepStrictEqual(
        yield* readHermesMessagesSince(file, "root", { afterId: 12, afterTimestamp: 0 }),
        { maxId: 24, messages: [] },
      );
      assert.deepStrictEqual(
        yield* readHermesMessagesSince(path.join(dir, "missing.db"), "root", {
          afterId: null,
          afterTimestamp: 0,
        }),
        { maxId: null, messages: [] },
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
