import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as NodeSqlite from "node:sqlite";

import { readHermesProfiles } from "./profiles.ts";
import {
  readRemoteHermesAvatar,
  readRemoteHermesMessagesSince,
  readRemoteHermesProfiles,
  readRemoteHermesSessions,
  readRemoteHermesWorkspace,
} from "./remote.ts";
import { hermesAcpSpawnInput } from "./server/adapter.ts";
import { checkHermesProviderStatus } from "./server/status.ts";
import { hermesProfileHome, readHermesMessagesSince, readHermesSessions } from "./sessions.ts";

// Stands in for OpenSSH: logs its argv, then runs the remote command with `sh -c` under a fake
// remote HOME, in its own session as a signal to ssh never reaches the remote. When killed it
// drops the "connection": the remote command's stdin closes.
const FAKE_SSH = `#!/usr/bin/env python3
import json, os, signal, subprocess, sys, threading
with open(os.environ["FAKE_SSH_LOG"], "a") as log:
    log.write(json.dumps(sys.argv[1:]) + "\\n")
args = sys.argv[1:]
while args[0] != "--":
    args = args[2:] if args[0] == "-o" else args[1:]
command = " ".join(args[2:])
env = {key: value for key, value in os.environ.items() if key != "HERMES_HOME"}
env["HOME"] = os.environ["FAKE_SSH_HOME"]
child = subprocess.Popen(
    ["/bin/sh", "-c", command], stdin=subprocess.PIPE, env=env, cwd=env["HOME"], start_new_session=True
)
def pump():
    try:
        for chunk in iter(lambda: os.read(0, 65536), b""):
            child.stdin.write(chunk)
            child.stdin.flush()
        child.stdin.close()
    except (OSError, ValueError):
        pass
threading.Thread(target=pump, daemon=True).start()
def hang_up(*_):
    try:
        child.stdin.close()
    except (OSError, ValueError):
        pass
    os._exit(255)
signal.signal(signal.SIGTERM, hang_up)
sys.exit(child.wait())
`;

// The remote Hermes: answers the version probe; as an ACP server it prints its argv, runs until
// its stdin closes, then prints "eof".
const FAKE_HERMES = `#!/bin/sh
if [ "$1" = acp ] && [ "$2" = --version ]; then echo 'Hermes ACP 1.0.6'; exit 0; fi
python3 -c 'import json, sys; print(json.dumps(sys.argv[1:]), flush=True)' "$@"
cat > /dev/null
echo '"eof"'
`;

const AVATAR_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 255, 10, 13]);

const makeStateDb = (file: string, workspace: string) =>
  Effect.sync(() => {
    const db = new NodeSqlite.DatabaseSync(file);
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, source TEXT NOT NULL, created_source TEXT, model_config TEXT,
        parent_session_id TEXT, started_at REAL NOT NULL, end_reason TEXT,
        message_count INTEGER DEFAULT 0, title TEXT, last_activity_at REAL, cwd TEXT,
        archived INTEGER NOT NULL DEFAULT 0, auto_archived INTEGER NOT NULL DEFAULT 0,
        hidden INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL,
        content TEXT, timestamp REAL NOT NULL, reasoning TEXT, reasoning_content TEXT,
        active INTEGER NOT NULL DEFAULT 1, compacted INTEGER NOT NULL DEFAULT 0,
        _compressed_summary INTEGER NOT NULL DEFAULT 0, display_identity BLOB, message_uid TEXT
      );
    `);
    const insert = db.prepare(
      `INSERT INTO sessions (id, source, parent_session_id, started_at, end_reason,
         message_count, title, cwd) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run("it's root", "cli", null, 100, "compression", 4, null, workspace);
    insert.run("tip one", "cli", "it's root", 150, null, 6, null, null);
    insert.run("titled", "telegram", null, 300, null, 2, "Groceries", "/gone/folder");
    insert.run("cron", "cron", null, 400, null, 2, "Nightly", null);
    insert.run("bot chat", "local", null, 50, "compression", 8, "Bot Chat", null);
    insert.run("bot chat tip", "local", "bot chat", 60, null, 3, null, null);
    insert.run("inbox", "local", null, 500, null, 2, "Agent Inbox", null);
    db.exec("UPDATE sessions SET hidden = 1 WHERE id IN ('bot chat', 'bot chat tip', 'inbox')");
    const message = db.prepare(
      "INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, ?, ?, ?)",
    );
    message.run("tip one", "user", "later question", 160);
    message.run("it's root", "user", "  first\n question  ", 110);
    db.prepare(
      "INSERT INTO messages (session_id, role, content, timestamp, reasoning) VALUES (?, ?, ?, ?, ?)",
    ).run("tip one", "assistant", "later answer", 160, "weighing it");
    db.close();
  });

const setUp = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-hermes-remote-" });
  const home = path.join(dir, "remote-home");
  const root = path.join(home, ".hermes");
  const workspace = path.join(home, "work");
  yield* fs.makeDirectory(path.join(root, "profiles", "cto-assistant"), { recursive: true });
  yield* fs.makeDirectory(path.join(root, "profiles", "no-identity"), { recursive: true });
  yield* fs.makeDirectory(path.join(root, "profiles", "removed"), { recursive: true });
  yield* fs.makeDirectory(path.join(root, "profiles", ".deleted", "removed"), { recursive: true });
  yield* fs.makeDirectory(path.join(home, ".local", "bin"), { recursive: true });
  yield* fs.makeDirectory(workspace);
  yield* fs.writeFileString(path.join(root, "config.yaml"), "model: x\n");
  yield* fs.writeFileString(path.join(root, "profiles", "removed", "SOUL.md"), "soul");
  yield* fs.writeFileString(
    path.join(root, "profiles", "cto-assistant", "profile.yaml"),
    "ui_meta:\n  hermes-bots:\n    title: CTO Assistant\n",
  );
  yield* makeStateDb(path.join(root, "profiles", "cto-assistant", "state.db"), workspace);
  yield* fs.makeDirectory(path.join(root, "profiles", "cto-assistant", "assets"));
  yield* fs.writeFile(
    path.join(root, "profiles", "cto-assistant", "assets", "avatar.webp"),
    AVATAR_BYTES,
  );
  const bin = path.join(dir, "bin");
  yield* fs.makeDirectory(bin);
  yield* fs.writeFileString(path.join(bin, "ssh"), FAKE_SSH);
  yield* fs.chmod(path.join(bin, "ssh"), 0o755);
  const hermes = path.join(home, ".local", "bin", "hermes");
  yield* fs.writeFileString(hermes, FAKE_HERMES);
  yield* fs.chmod(hermes, 0o755);
  const sshLog = path.join(dir, "ssh.log");
  const hostEnvironment = yield* HostProcess.Environment;
  const environment = {
    ...hostEnvironment,
    PATH: `${bin}:${hostEnvironment.PATH ?? ""}`,
    FAKE_SSH_LOG: sshLog,
    FAKE_SSH_HOME: home,
  };
  const sshCalls = fs.readFileString(sshLog).pipe(
    Effect.map((text) =>
      text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as ReadonlyArray<string>),
    ),
  );
  return {
    home,
    root,
    workspace,
    environment,
    sshCalls,
    remote: { host: "mini", binaryPath: "hermes", environment },
  };
});

describe("remote Hermes over ssh", () => {
  it.effect("lists the same profiles as a local read of that machine's Hermes root", () =>
    Effect.gen(function* () {
      const { root, remote, sshCalls } = yield* setUp;
      const profiles = yield* readRemoteHermesProfiles(remote);
      assert.deepStrictEqual(
        profiles.map(({ name, title, avatar }) => [name, title, avatar?.fileName ?? null]),
        [
          ["default", "Hermes", null],
          ["cto-assistant", "CTO Assistant", "avatar.webp"],
        ],
      );
      assert.deepStrictEqual(profiles, yield* readHermesProfiles(root));
      assert.deepStrictEqual(yield* sshCalls, [
        ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "--", "mini", "exec python3 -"],
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reads an avatar's exact bytes, and null once it is gone", () =>
    Effect.gen(function* () {
      const { root, remote } = yield* setUp;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      assert.deepStrictEqual(
        yield* readRemoteHermesAvatar(remote, "cto-assistant", "avatar.webp"),
        AVATAR_BYTES,
      );
      assert.isNull(yield* readRemoteHermesAvatar(remote, "default", "avatar.png"));
      yield* fs.remove(path.join(root, "profiles", "cto-assistant", "assets", "avatar.webp"));
      assert.isNull(yield* readRemoteHermesAvatar(remote, "cto-assistant", "avatar.webp"));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("lists the same sessions as a local read of the remote state.db", () =>
    Effect.gen(function* () {
      const { root, remote } = yield* setUp;
      const path = yield* Path.Path;
      const sessions = yield* readRemoteHermesSessions(remote, "cto-assistant");
      assert.deepStrictEqual(sessions, [
        {
          id: "bot chat tip",
          lineageIds: ["bot chat", "bot chat tip"],
          title: "Bot Chat",
          source: "local",
          lastActiveAt: 60,
          messageCount: 3,
          isMain: true,
        },
        {
          id: "titled",
          lineageIds: ["titled"],
          title: "Groceries",
          source: "telegram",
          lastActiveAt: 300,
          messageCount: 2,
          isMain: false,
        },
        {
          id: "tip one",
          lineageIds: ["it's root", "tip one"],
          title: "first question",
          source: "cli",
          lastActiveAt: 160,
          messageCount: 6,
          isMain: false,
        },
      ]);
      const local = yield* readHermesSessions(
        path.join(yield* hermesProfileHome(root, "cto-assistant"), "state.db"),
      );
      assert.deepStrictEqual(sessions, local);
      assert.deepStrictEqual(
        yield* readRemoteHermesSessions(remote, "cto-assistant", { id: "it's root", limit: 1 }),
        local.filter((session) => session.id === "tip one"),
      );
      assert.deepStrictEqual(yield* readRemoteHermesSessions(remote, "default"), []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reads a session's new messages as a local read of the remote state.db does", () =>
    Effect.gen(function* () {
      const { root, remote, sshCalls } = yield* setUp;
      const path = yield* Path.Path;
      const stateDb = path.join(yield* hermesProfileHome(root, "cto-assistant"), "state.db");
      const cursor = { afterId: 1, afterTimestamp: 0 };
      const since = yield* readRemoteHermesMessagesSince(
        remote,
        "cto-assistant",
        "it's root",
        cursor,
      );
      assert.deepStrictEqual(
        since.messages.map(({ key, role, text }) => [key, role, text]),
        [
          ["2", "user", "first\n question"],
          ["3-reasoning", "reasoning", "weighing it"],
          ["3", "assistant", "later answer"],
        ],
      );
      assert.strictEqual(since.maxId, 3);
      assert.deepStrictEqual(since, yield* readHermesMessagesSince(stateDb, "it's root", cursor));
      assert.deepStrictEqual(
        yield* readRemoteHermesMessagesSince(remote, "cto-assistant", "it's root", {
          afterId: null,
          afterTimestamp: 120,
        }).pipe(Effect.map(({ messages }) => messages.map(({ key }) => key))),
        ["1", "3-reasoning", "3"],
      );
      assert.deepStrictEqual(
        yield* readRemoteHermesMessagesSince(remote, "default", "it's root", cursor),
        { maxId: null, messages: [] },
      );
      assert.strictEqual((yield* sshCalls).length, 3);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("works in a session's stored remote folder, else the remote home", () =>
    Effect.gen(function* () {
      const { home, workspace, remote } = yield* setUp;
      assert.strictEqual(
        yield* readRemoteHermesWorkspace(remote, "cto-assistant", "it's root"),
        workspace,
      );
      assert.strictEqual(yield* readRemoteHermesWorkspace(remote, "cto-assistant", "titled"), home);
      assert.strictEqual(yield* readRemoteHermesWorkspace(remote, "cto-assistant"), home);
      assert.strictEqual(yield* readRemoteHermesWorkspace(remote, "missing", "x"), home);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("checks the remote Hermes and offers its profiles as models", () =>
    Effect.gen(function* () {
      const { home, environment } = yield* setUp;
      const provider = yield* checkHermesProviderStatus(
        { enabled: true, binaryPath: "hermes", sshHost: "mini" },
        environment,
        home,
      );
      assert.strictEqual(provider.status, "ready");
      assert.strictEqual(provider.version, "1.0.6");
      assert.deepStrictEqual(
        provider.models.map((model) => model.slug),
        ["default", "cto-assistant"],
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("runs ACP on the host with each argument intact, and ends it when ssh ends", () =>
    Effect.gen(function* () {
      const { home, environment, sshCalls } = yield* setUp;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawn = hermesAcpSpawnInput(
        { binaryPath: "~/.local/bin/hermes", sshHost: "mini" },
        `it's a "bot" $(touch pwned)`,
        home,
        environment,
      );
      assert.strictEqual(spawn.command, "ssh");
      const child = yield* spawner.spawn(
        ChildProcess.make(spawn.command, spawn.args, { cwd: spawn.cwd!, env: spawn.env! }),
      );
      // Ending ssh once Hermes runs; stdout ends only when the remote Hermes has exited too.
      const lines = yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.tap((line) => (line.startsWith("[") ? child.kill() : Effect.void)),
        Stream.runCollect,
      );
      assert.deepStrictEqual(
        lines.map((line) => JSON.parse(line) as unknown),
        [["-p", `it's a "bot" $(touch pwned)`, "acp"], "eof"],
      );
      const fs = yield* FileSystem.FileSystem;
      assert.isFalse(yield* fs.exists(path.join(home, "pwned")));
      assert.deepStrictEqual((yield* sshCalls)[0]?.slice(0, 7), [
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=10",
        "--",
        "mini",
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
