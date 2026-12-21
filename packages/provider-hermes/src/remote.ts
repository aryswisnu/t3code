import { spawnAndCollect } from "@t3tools/provider-core/server/snapshotProbe";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess } from "effect/process";

import {
  HERMES_AVATAR_TYPES,
  HERMES_PROFILE_IDENTITY_MARKERS,
  HERMES_PROFILE_NAME,
  hermesAvatar,
  hermesProfileFromYaml,
} from "./profiles.ts";
import {
  foldHermesMessages,
  foldHermesSessions,
  HERMES_MESSAGES_QUERIES,
  HERMES_SESSION_CWD_SQL,
  HERMES_STATE_QUERIES,
  type HermesMessagesCursor,
  hermesMessagesParams,
} from "./sessions.ts";

/** Hermes on another machine, reached with the system `ssh` and its config, keys and agent. */
export interface HermesRemote {
  readonly host: string;
  /** The Hermes binary on the remote; `~/` is the remote home. */
  readonly binaryPath: string;
  /** The local environment `ssh` runs with. */
  readonly environment: NodeJS.ProcessEnv;
}

export class HermesRemoteError extends Schema.TaggedError<HermesRemoteError>()(
  "HermesRemoteError",
  { host: Schema.String, detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Hermes on ${this.host}: ${this.detail}`;
  }
}

const REMOTE_HELPER_TIMEOUT = "30 seconds";

/** One POSIX shell word. */
const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

const remoteBinary = (binaryPath: string) => {
  const binary = binaryPath || "hermes";
  if (binary === "~") return '"$HOME"';
  return binary.startsWith("~/") ? `"$HOME"/${shellQuote(binary.slice(2))}` : shellQuote(binary);
};

/** The remote shell command that runs Hermes; non-login ssh shells lack `~/.local/bin` on PATH. */
export const hermesRemoteCommand = (binaryPath: string, args: ReadonlyArray<string>): string =>
  [
    'export PATH="$HOME/.local/bin:$PATH";',
    "exec",
    remoteBinary(binaryPath),
    ...args.map(shellQuote),
  ].join(" ");

/** `ssh` arguments that run one remote command: no prompts, no tty, `--` so the host is never an option. */
export const hermesSshArgs = (host: string, remoteCommand: string): ReadonlyArray<string> => [
  "-T",
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=10",
  "--",
  host,
  remoteCommand,
];

// Runs on the remote with its system python3: the same reads as profiles.ts and sessions.ts,
// with the state.db opened read-only. profile.yaml goes back as text: python3 has no YAML module.
const REMOTE_HELPER_PY = `
import base64, json, os, re, sqlite3, sys, urllib.parse

def hermes_root():
    configured = os.environ.get("HERMES_HOME", "").strip()
    if not configured:
        return os.path.join(os.path.expanduser("~"), ".hermes")
    root = os.path.expanduser(configured)
    parent = os.path.dirname(root)
    return os.path.dirname(parent) if os.path.basename(parent) == "profiles" else root

def read_text(path):
    try:
        with open(path, encoding="utf-8") as file:
            return file.read()
    except (OSError, UnicodeDecodeError):
        return None

def profile_home(profile):
    root = hermes_root()
    return root if profile == "default" else os.path.join(root, "profiles", profile)

def avatar_file(home, extensions):
    for extension in extensions:
        path = os.path.join(home, "assets", "avatar." + extension)
        if os.path.isfile(path):
            return extension, path
    return None, None

def profile_entry(name, home, request):
    extension, path = avatar_file(home, request["avatarExtensions"])
    avatar = None
    if path is not None:
        info = os.stat(path)
        avatar = {"extension": extension, "modifiedAtMs": info.st_mtime_ns // 1000000, "size": info.st_size}
    return {"name": name, "profileYaml": read_text(os.path.join(home, "profile.yaml")), "avatar": avatar}

def profiles(request):
    root = hermes_root()
    if not os.path.isdir(root):
        return []
    found = [profile_entry("default", root, request)]
    profiles_dir = os.path.join(root, "profiles")
    try:
        names = sorted(os.listdir(profiles_dir))
    except OSError:
        names = []
    for name in names:
        home = os.path.join(profiles_dir, name)
        if (
            name == "default"
            or not re.fullmatch(request["profileName"], name)
            or not os.path.isdir(home)
            or os.path.exists(os.path.join(profiles_dir, ".deleted", name))
            or not any(os.path.exists(os.path.join(home, marker)) for marker in request["markers"])
        ):
            continue
        found.append(profile_entry(name, home, request))
    return found

def avatar(request):
    _, path = avatar_file(profile_home(request["profile"]), [request["extension"]])
    if path is None:
        return None
    with open(path, "rb") as file:
        return base64.b64encode(file.read()).decode("ascii")

def connect(profile):
    state_db = os.path.join(profile_home(profile), "state.db")
    if not os.path.exists(state_db):
        return None
    db = sqlite3.connect("file:" + urllib.parse.quote(state_db) + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA busy_timeout = 1000")
    return db

def sessions(request):
    db = connect(request["profile"])
    if db is None:
        return {"segments": [], "firstUserMessages": []}
    try:
        segments = [dict(row) for row in db.execute(request["segmentsSql"], request["segmentsParams"])]
        ids = json.dumps([segment["id"] for segment in segments])
        first = [dict(row) for row in db.execute(request["firstUserMessagesSql"], [ids])]
        return {"segments": segments, "firstUserMessages": first}
    finally:
        db.close()

def workspace(request):
    cwd = None
    db = connect(request["profile"]) if request.get("sessionId") is not None else None
    if db is not None:
        try:
            row = db.execute(request["cwdSql"], [request["sessionId"]]).fetchone()
            if row is not None and isinstance(row["cwd"], str):
                cwd = row["cwd"].strip()
        finally:
            db.close()
    return {"cwd": cwd if cwd and os.path.isdir(cwd) else None}

def messages_since(request):
    db = connect(request["profile"])
    if db is None:
        return {"maxId": None, "rows": []}
    try:
        max_id = db.execute(request["maxIdSql"], [request["sessionId"]]).fetchone()["max_id"]
        if max_id is None:
            return {"maxId": None, "rows": []}
        params = [max_id if value == "$maxId" else value for value in request["messagesParams"]]
        return {"maxId": max_id, "rows": [dict(row) for row in db.execute(request["messagesSql"], params)]}
    finally:
        db.close()

def main(request):
    ops = {
        "profiles": profiles,
        "sessions": sessions,
        "workspace": workspace,
        "avatar": avatar,
        "messagesSince": messages_since,
    }
    result = ops[request["op"]](request)
    json.dump({"home": os.path.expanduser("~"), "result": result}, sys.stdout)
`;

/** The python3 program for one helper request; the request rides in as a JSON string literal. */
const hermesRemoteHelperScript = (request: Record<string, unknown>): string =>
  `${REMOTE_HELPER_PY}\nmain(json.loads(${JSON.stringify(JSON.stringify(request))}))\n`;

/** Runs one helper request on the remote and returns its JSON output. */
const runHelper = Effect.fn("runHermesRemoteHelper")(function* (
  remote: HermesRemote,
  request: Record<string, unknown>,
) {
  const output = yield* spawnAndCollect(
    "ssh",
    ChildProcess.make("ssh", hermesSshArgs(remote.host, "exec python3 -"), {
      env: remote.environment,
      stdin: Stream.make(new TextEncoder().encode(hermesRemoteHelperScript(request))),
    }),
  ).pipe(
    Effect.timeout(REMOTE_HELPER_TIMEOUT),
    Effect.mapError(
      (cause) => new HermesRemoteError({ host: remote.host, detail: "ssh did not run.", cause }),
    ),
  );
  if (output.code !== 0) {
    return yield* new HermesRemoteError({
      host: remote.host,
      detail: output.stderr.trim() || `ssh exited with code ${output.code}.`,
    });
  }
  return output.stdout;
});

const helperOutput = <S extends Schema.Top>(result: S) =>
  Schema.fromJsonString(Schema.Struct({ home: Schema.String, result }));

const decodeWith =
  <A>(remote: HermesRemote, decode: (stdout: string) => Effect.Effect<A, Schema.SchemaError>) =>
  (stdout: string) =>
    decode(stdout).pipe(
      Effect.mapError(
        (cause) =>
          new HermesRemoteError({
            host: remote.host,
            detail: "The remote helper returned unreadable output.",
            cause,
          }),
      ),
    );

const decodeProfilesOutput = Schema.decodeEffect(
  helperOutput(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        profileYaml: Schema.NullOr(Schema.String),
        avatar: Schema.NullOr(
          Schema.Struct({
            extension: Schema.String,
            modifiedAtMs: Schema.Number,
            size: Schema.Number,
          }),
        ),
      }),
    ),
  ),
);

/** The profiles `readHermesProfiles` gives, read on the remote in one ssh round trip. */
export const readRemoteHermesProfiles = Effect.fn("readRemoteHermesProfiles")(function* (
  remote: HermesRemote,
) {
  const { result } = yield* runHelper(remote, {
    op: "profiles",
    profileName: HERMES_PROFILE_NAME.source,
    markers: HERMES_PROFILE_IDENTITY_MARKERS,
    avatarExtensions: HERMES_AVATAR_TYPES.map(([extension]) => extension),
  }).pipe(Effect.flatMap(decodeWith(remote, decodeProfilesOutput)));
  return result.map((profile) =>
    hermesProfileFromYaml(
      profile.name,
      profile.profileYaml,
      profile.avatar === null
        ? null
        : hermesAvatar(profile.avatar.extension, profile.avatar.modifiedAtMs, profile.avatar.size),
    ),
  );
});

const decodeAvatarOutput = Schema.decodeEffect(helperOutput(Schema.NullOr(Schema.String)));

/** The bytes of a profile's avatar file on the remote, or null when it is gone. */
export const readRemoteHermesAvatar = Effect.fn("readRemoteHermesAvatar")(function* (
  remote: HermesRemote,
  profile: string,
  fileName: string,
) {
  const { result } = yield* runHelper(remote, {
    op: "avatar",
    profile,
    extension: fileName.slice(fileName.lastIndexOf(".") + 1),
  }).pipe(Effect.flatMap(decodeWith(remote, decodeAvatarOutput)));
  return result === null ? null : new Uint8Array(Buffer.from(result, "base64"));
});

const decodeSessionsOutput = Schema.decodeEffect(
  helperOutput(
    Schema.Struct({
      segments: Schema.Array(
        Schema.Struct({
          root_id: Schema.String,
          id: Schema.String,
          source: Schema.String,
          created_source: Schema.NullOr(Schema.String),
          title: Schema.NullOr(Schema.String),
          message_count: Schema.NullOr(Schema.Number),
          is_main: Schema.Number,
          archived: Schema.Number,
          auto_archived: Schema.Number,
          end_reason: Schema.NullOr(Schema.String),
          last_active: Schema.Number,
        }),
      ),
      firstUserMessages: Schema.Array(
        Schema.Struct({
          session_id: Schema.String,
          content: Schema.String,
          timestamp: Schema.Number,
          id: Schema.Number,
        }),
      ),
    }),
  ),
);

/** The profile's sessions as `readHermesSessions` gives them, from the remote state.db. */
export const readRemoteHermesSessions = Effect.fn("readRemoteHermesSessions")(function* (
  remote: HermesRemote,
  profile: string,
  options: { readonly limit?: number; readonly id?: string } = {},
) {
  const { result } = yield* runHelper(remote, {
    op: "sessions",
    profile,
    segmentsSql: HERMES_STATE_QUERIES.segments.sql,
    segmentsParams: HERMES_STATE_QUERIES.segments.params,
    firstUserMessagesSql: HERMES_STATE_QUERIES.firstUserMessages.sql,
  }).pipe(Effect.flatMap(decodeWith(remote, decodeSessionsOutput)));
  return foldHermesSessions(result, options);
});

const decodeWorkspaceOutput = Schema.decodeEffect(
  helperOutput(Schema.Struct({ cwd: Schema.NullOr(Schema.String) })),
);

/**
 * The remote folder a Hermes session runs in: the resumed session's stored cwd when it still
 * exists there, else the remote home.
 */
export const readRemoteHermesWorkspace = Effect.fn("readRemoteHermesWorkspace")(function* (
  remote: HermesRemote,
  profile: string,
  sessionId?: string,
) {
  const { home, result } = yield* runHelper(remote, {
    op: "workspace",
    profile,
    sessionId: sessionId ?? null,
    cwdSql: HERMES_SESSION_CWD_SQL,
  }).pipe(Effect.flatMap(decodeWith(remote, decodeWorkspaceOutput)));
  return result.cwd ?? home;
});

const decodeMessagesOutput = Schema.decodeEffect(
  helperOutput(
    Schema.Struct({
      maxId: Schema.NullOr(Schema.Number),
      rows: Schema.Array(
        Schema.Struct({
          id: Schema.Number,
          role: Schema.String,
          content: Schema.NullOr(Schema.String),
          reasoning_content: Schema.NullOr(Schema.String),
          reasoning: Schema.NullOr(Schema.String),
          timestamp: Schema.Number,
        }),
      ),
    }),
  ),
);

/** `readHermesMessagesSince` on the remote state.db, in one ssh round trip. */
export const readRemoteHermesMessagesSince = Effect.fn("readRemoteHermesMessagesSince")(function* (
  remote: HermesRemote,
  profile: string,
  sessionId: string,
  cursor: HermesMessagesCursor,
) {
  const { result } = yield* runHelper(remote, {
    op: "messagesSince",
    profile,
    sessionId,
    maxIdSql: HERMES_MESSAGES_QUERIES.maxId,
    messagesSql: HERMES_MESSAGES_QUERIES.messages,
    messagesParams: hermesMessagesParams(sessionId, cursor, "$maxId"),
  }).pipe(Effect.flatMap(decodeWith(remote, decodeMessagesOutput)));
  return foldHermesMessages(result);
});
