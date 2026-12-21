import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as NodeSqlite from "node:sqlite";

import { hermesProfileHome, readHermesSessions } from "./sessions.ts";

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
        archived INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL,
        content TEXT, timestamp REAL NOT NULL
      );
    `);
    const insert = db.prepare(
      `INSERT INTO sessions (id, source, created_source, model_config, parent_session_id,
         started_at, end_reason, message_count, title, last_activity_at, archived, hidden)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
