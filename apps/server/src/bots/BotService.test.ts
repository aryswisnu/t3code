import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BotId, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as NodeSqlite from "node:sqlite";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotService from "./BotService.ts";

// A fake Hermes root per test run; the real ~/.hermes is never read.
const hermesHome = Layer.effect(
  HostProcess.Environment,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bots-hermes-" });
    yield* fs.writeFileString(path.join(root, "config.yaml"), "model: x\n");
    const profile = path.join(root, "profiles", "cto_assistant");
    yield* fs.makeDirectory(profile, { recursive: true });
    yield* fs.writeFileString(
      path.join(profile, "profile.yaml"),
      "ui_meta:\n  hermes-bots:\n    title: CTO Assistant\n",
    );
    return { HERMES_HOME: root };
  }),
);

const layer = BotService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      SqlitePersistence.layerMemory,
      hermesHome,
      ServerSettings.ServerSettingsService.layerTest(),
    ),
  ),
  Layer.provideMerge(NodeServices.layer),
);

it.layer(layer)("BotService", (it) => {
  it.effect("lists the Hermes profiles as bots, read again on every list", () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      assert.deepStrictEqual((yield* bots.list()).bots, [
        {
          id: BotId.make("default"),
          slug: "default",
          name: "Hermes",
          avatar: "H",
          color: BotService.BOT_COLOR,
        },
        {
          id: BotId.make("cto_assistant"),
          slug: "cto-assistant",
          name: "CTO Assistant",
          avatar: "C",
          color: BotService.BOT_COLOR,
        },
      ]);
      assert.strictEqual((yield* bots.findBySlug("cto-assistant"))?.id, "cto_assistant");

      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { HERMES_HOME: root } = yield* HostProcess.Environment;
      yield* fs.makeDirectory(path.join(root!, "profiles", "researcher"), { recursive: true });
      yield* fs.writeFileString(path.join(root!, "profiles", "researcher", "SOUL.md"), "soul");
      assert.deepStrictEqual(
        (yield* bots.list()).bots.map((bot) => bot.slug),
        ["default", "cto-assistant", "researcher"],
      );
    }),
  );

  it.effect("lists a profile's Hermes sessions from its own state.db, main chat then newest", () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const path = yield* Path.Path;
      const { HERMES_HOME: root } = yield* HostProcess.Environment;
      const db = new NodeSqlite.DatabaseSync(
        path.join(root!, "profiles", "cto_assistant", "state.db"),
      );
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
        INSERT INTO sessions (id, source, started_at, message_count, title)
          VALUES ('s-telegram', 'telegram', 1798761600, 4, 'Groceries'),
                 ('s-cli', 'cli', 1798848000, 2, NULL),
                 ('s-cron', 'cron', 1798934400, 2, 'Nightly'),
                 ('s-bot', 'local', 1798675200, 3, 'Bot Chat');
        UPDATE sessions SET hidden = 1 WHERE id = 's-bot';
        INSERT INTO messages (session_id, role, content, timestamp)
          VALUES ('s-cli', 'user', 'Fix the build', 1798848060);
      `);
      db.close();

      assert.deepStrictEqual(yield* bots.listSessions(BotId.make("cto_assistant")), [
        {
          hermesSessionId: "s-bot",
          title: "Bot Chat",
          source: "local",
          lastActiveAt: "2026-12-31T00:00:00.000Z",
          messageCount: 3,
          threadId: null,
          isMain: true,
        },
        {
          hermesSessionId: "s-cli",
          title: "Fix the build",
          source: "cli",
          lastActiveAt: "2027-01-02T00:01:00.000Z",
          messageCount: 2,
          threadId: null,
          isMain: false,
        },
        {
          hermesSessionId: "s-telegram",
          title: "Groceries",
          source: "telegram",
          lastActiveAt: "2027-01-01T00:00:00.000Z",
          messageCount: 4,
          threadId: null,
          isMain: false,
        },
      ]);
      // The default profile has no state.db yet.
      assert.deepStrictEqual(yield* bots.listSessions(BotId.make("default")), []);
      const missing = yield* Effect.flip(bots.listSessions(BotId.make("missing")));
      assert.strictEqual(missing._tag, "BotError");
    }),
  );
});

const REMOTE_AVATAR = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70]);

// Hermes on an SSH host: a fake `ssh` runs the helper locally against a "remote" root that only
// the remote side can see, so the bots listed prove the read went over ssh.
const remoteHermes = Layer.effect(
  HostProcess.Environment,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bots-remote-hermes-" });
    const remoteRoot = path.join(dir, "remote");
    yield* fs.makeDirectory(path.join(remoteRoot, "profiles", "remote_bot"), { recursive: true });
    yield* fs.writeFileString(path.join(remoteRoot, "profiles", "remote_bot", "SOUL.md"), "soul");
    yield* fs.makeDirectory(path.join(remoteRoot, "profiles", "remote_bot", "assets"));
    yield* fs.writeFile(
      path.join(remoteRoot, "profiles", "remote_bot", "assets", "avatar.jpg"),
      REMOTE_AVATAR,
    );
    const bin = path.join(dir, "bin");
    yield* fs.makeDirectory(bin);
    yield* fs.writeFileString(
      path.join(bin, "ssh"),
      '#!/bin/sh\necho call >> "$FAKE_SSH_LOG"\nHERMES_HOME="$FAKE_REMOTE_HERMES" exec python3 -\n',
    );
    yield* fs.chmod(path.join(bin, "ssh"), 0o755);
    const hostEnvironment = yield* HostProcess.Environment;
    return {
      HERMES_HOME: path.join(dir, "local"),
      FAKE_REMOTE_HERMES: remoteRoot,
      FAKE_SSH_LOG: path.join(dir, "ssh.log"),
      PATH: `${bin}:${hostEnvironment.PATH ?? ""}`,
    };
  }),
);

const remoteLayer = BotService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      SqlitePersistence.layerMemory,
      remoteHermes,
      ServerSettings.ServerSettingsService.layerTest({
        providerInstances: {
          [ProviderInstanceId.make("hermes")]: {
            driver: ProviderDriverKind.make("hermes"),
            config: { sshHost: "mini" },
          },
        },
      }),
    ),
  ),
  Layer.provideMerge(NodeServices.layer),
);

it.layer(remoteLayer)("BotService with Hermes on an SSH host", (it) => {
  it.effect("lists the host's profiles and sessions", () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      assert.deepStrictEqual(
        (yield* bots.list()).bots.map((bot) => bot.id),
        ["default", "remote_bot"],
      );
      assert.deepStrictEqual(yield* bots.listSessions(BotId.make("remote_bot")), []);
    }),
  );

  it.effect("fetches a remote avatar over ssh once per file version", () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const fs = yield* FileSystem.FileSystem;
      const { FAKE_SSH_LOG: log } = yield* HostProcess.Environment;
      const sshCalls = fs
        .readFileString(log!)
        .pipe(Effect.map((text) => text.trim().split("\n").length));
      const first = yield* bots.avatar(BotId.make("remote_bot"));
      assert.deepStrictEqual(first, { bytes: REMOTE_AVATAR, mimeType: "image/jpeg" });
      const afterFirst = yield* sshCalls;
      // The profile list is cached briefly and the image per version: a repeat runs no ssh.
      assert.deepStrictEqual(yield* bots.avatar(BotId.make("remote_bot")), first);
      assert.strictEqual(yield* sshCalls, afterFirst);
      assert.isNull(yield* bots.avatar(BotId.make("default")));
    }),
  );
});
