import {
  BOT_SESSIONS_DEFAULT_LIMIT,
  Bot,
  BotError,
  BotId,
  BotSlug,
  type BotListResult,
  type BotSession,
  ProviderDriverKind,
  ThreadId,
} from "@t3tools/contracts";
import {
  type HermesAvatar,
  type HermesProfile,
  hermesRoot,
  readHermesAvatar,
  readHermesProfiles,
} from "@t3tools/provider-hermes/profiles";
import {
  type HermesRemote,
  readRemoteHermesAvatar,
  readRemoteHermesMessagesSince,
  readRemoteHermesProfiles,
  readRemoteHermesSessions,
} from "@t3tools/provider-hermes/remote";
import {
  type HermesMessagesCursor,
  type HermesMessagesSince,
  type HermesSession,
  hermesProfileHome,
  readHermesMessagesSince,
  readHermesSessions,
} from "@t3tools/provider-hermes/sessions";
import { HermesSettings } from "@t3tools/provider-hermes/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSettings from "../serverSettings.ts";

/** Bots are Hermes profiles: one color, their title's first letter as the avatar. */
export const BOT_COLOR = "#6d28d9";

const isBotSlug = Schema.is(BotSlug);
const decodeHermesSettings = Schema.decodeUnknownOption(HermesSettings);
const HERMES_DRIVER = ProviderDriverKind.make("hermes");
// Mentions and session lists look the bots up often; each remote read is an ssh round trip.
const REMOTE_PROFILES_TTL_MS = 15_000;

/** A profile name as an `@slug`: Hermes allows `_` and 64 characters, mentions do not. */
const profileSlug = (name: string) =>
  name.replaceAll("_", "-").replace(/-+/g, "-").slice(0, 40).replace(/-+$/, "");

const botError = (message: string, cause?: unknown) =>
  new BotError({ message, ...(cause === undefined ? {} : { cause }) });

/** A bot with its Hermes avatar file, which the bot list signs a URL for. */
export interface BotWithAvatar {
  readonly bot: Bot;
  readonly avatar: HermesAvatar | null;
}

export interface BotAvatarImage {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

/** A Hermes session with the THOR chat that continues it. */
export interface BoundHermesSession extends HermesSession {
  readonly threadId: ThreadId | null;
}

export class BotService extends Context.Service<
  BotService,
  {
    /** The Hermes profiles, read from disk on every call, or briefly cached from the SSH host. */
    readonly list: () => Effect.Effect<BotListResult, BotError>;
    readonly listWithAvatars: () => Effect.Effect<ReadonlyArray<BotWithAvatar>, BotError>;
    /** The bot's avatar image, or null; a remote image is fetched once per file version. */
    readonly avatar: (id: BotId) => Effect.Effect<BotAvatarImage | null, BotError>;
    readonly find: (id: BotId) => Effect.Effect<Bot | null, BotError>;
    readonly findBySlug: (slug: string) => Effect.Effect<Bot | null, BotError>;
    /** The profile's Hermes sessions as `hermes sessions list` shows them, newest first. */
    readonly listSessions: (
      id: BotId,
      limit?: number,
    ) => Effect.Effect<ReadonlyArray<BotSession>, BotError>;
    /** The listed session whose lineage holds this id, or null. */
    readonly findSession: (
      id: BotId,
      hermesSessionId: string,
    ) => Effect.Effect<BoundHermesSession | null, BotError>;
    /** The SSH host Hermes runs on, or null when it runs on this machine. */
    readonly hermesHost: Effect.Effect<string | null, BotError>;
    /** The messages of a Hermes session's lineage after the cursor, read-only. */
    readonly messagesSince: (
      id: BotId,
      hermesSessionId: string,
      cursor: HermesMessagesCursor,
    ) => Effect.Effect<HermesMessagesSince, BotError>;
  }
>()("t3/bots/BotService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const remoteProfilesCache = yield* Ref.make<
    | {
        readonly host: string;
        readonly at: number;
        readonly profiles: ReadonlyArray<HermesProfile>;
      }
    | undefined
  >(undefined);
  // One image per host and profile, kept while its avatar version is unchanged.
  const remoteAvatars = yield* Ref.make(
    new Map<string, { readonly version: string; readonly image: BotAvatarImage }>(),
  );

  const root = Effect.gen(function* () {
    const environment = yield* HostProcess.Environment;
    const homeDirectory = yield* HostProcess.HomeDirectory;
    return yield* hermesRoot(environment, homeDirectory);
  }).pipe(Effect.provideService(Path.Path, path));

  /** The Hermes provider's SSH host, or null when Hermes runs on this machine. */
  const hermesRemote = Effect.gen(function* () {
    const settings = yield* serverSettings.getSettings;
    const instance = Object.values(settings.providerInstances).find(
      (candidate) => candidate.driver === HERMES_DRIVER,
    );
    const config = decodeHermesSettings(instance?.config ?? {});
    if (Option.isNone(config) || !config.value.sshHost) return null;
    return {
      host: config.value.sshHost,
      binaryPath: config.value.binaryPath,
      environment: yield* HostProcess.Environment,
    } satisfies HermesRemote;
  }).pipe(Effect.mapError((cause) => botError("Could not read the Hermes settings.", cause)));

  const readRemoteProfiles = Effect.fn("BotService.readRemoteProfiles")(function* (
    remote: HermesRemote,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const cached = yield* Ref.get(remoteProfilesCache);
    if (cached?.host === remote.host && now - cached.at < REMOTE_PROFILES_TTL_MS) {
      return cached.profiles;
    }
    const profiles = yield* readRemoteHermesProfiles(remote).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.mapError((cause) =>
        botError(`Could not list the Hermes profiles on ${remote.host}.`, cause),
      ),
    );
    yield* Ref.set(remoteProfilesCache, { host: remote.host, at: now, profiles });
    return profiles;
  });

  const listWithAvatars = Effect.fn("BotService.listWithAvatars")(function* () {
    const remote = yield* hermesRemote;
    const profiles =
      remote === null
        ? yield* root.pipe(
            Effect.flatMap(readHermesProfiles),
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          )
        : yield* readRemoteProfiles(remote);
    const seen = new Set<string>();
    const bots: Array<BotWithAvatar> = [];
    for (const profile of profiles) {
      const slug = profileSlug(profile.name);
      // Two names can share a slug (`a_b`, `a-b`); the first one keeps it.
      if (!isBotSlug(slug) || seen.has(slug)) continue;
      seen.add(slug);
      bots.push({
        bot: {
          id: BotId.make(profile.name),
          slug,
          name: profile.title.slice(0, 80),
          avatar: profile.title.trim().charAt(0).toUpperCase() || "H",
          color: BOT_COLOR,
        },
        avatar: profile.avatar,
      });
    }
    return bots;
  });

  const list = () =>
    listWithAvatars().pipe(Effect.map((entries) => ({ bots: entries.map(({ bot }) => bot) })));

  const avatar = Effect.fn("BotService.avatar")(function* (id: BotId) {
    const entry = (yield* listWithAvatars()).find(({ bot }) => bot.id === id);
    if (entry?.avatar == null) return null;
    const file = entry.avatar;
    const readError = (cause: unknown) =>
      botError(`Could not read @${entry.bot.slug}'s avatar.`, cause);
    const remote = yield* hermesRemote;
    if (remote === null) {
      return yield* root.pipe(
        Effect.flatMap((hermes) => hermesProfileHome(hermes, id)),
        Effect.flatMap((home) =>
          readHermesAvatar(home).pipe(
            Effect.flatMap((current) =>
              current === null
                ? Effect.succeed(null)
                : fs
                    .readFile(path.join(home, "assets", current.fileName))
                    .pipe(Effect.map((bytes) => ({ bytes, mimeType: current.mimeType }))),
            ),
          ),
        ),
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.mapError(readError),
      );
    }
    const key = `${remote.host}\u0000${id}`;
    const cached = (yield* Ref.get(remoteAvatars)).get(key);
    if (cached?.version === file.version) return cached.image;
    const bytes = yield* readRemoteHermesAvatar(remote, id, file.fileName).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.mapError(readError),
    );
    if (bytes === null) return null;
    const image = { bytes, mimeType: file.mimeType };
    yield* Ref.update(remoteAvatars, (images) =>
      new Map(images).set(key, { version: file.version, image }),
    );
    return image;
  });

  const find = (id: BotId) =>
    list().pipe(Effect.map(({ bots }) => bots.find((bot) => bot.id === id) ?? null));
  const findBySlug = (slug: string) =>
    list().pipe(Effect.map(({ bots }) => bots.find((bot) => bot.slug === slug) ?? null));

  // A Hermes provider thread names its ACP session, which stays the lineage's first id while
  // Hermes compresses it under new ids, so any id of the lineage binds it.
  const boundThreads = (nativeIds: ReadonlyArray<string>) =>
    nativeIds.length === 0
      ? Effect.succeed(new Map<string, ThreadId>())
      : sql<{ readonly native_id: string; readonly thread_id: string }>`
          SELECT json_extract(provider.payload_json, '$.nativeThreadRef.nativeId') AS native_id,
            provider.thread_id
          FROM orchestration_v2_projection_provider_threads AS provider
          JOIN orchestration_v2_projection_threads AS thread
            ON thread.thread_id = provider.thread_id
          WHERE provider.driver = 'hermes'
            AND thread.deleted_at IS NULL
            AND json_extract(provider.payload_json, '$.nativeThreadRef.nativeId') IN ${sql.in(nativeIds)}
          -- The map keeps the last row, so the most recently updated chat wins.
          ORDER BY thread.updated_at ASC
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.map(
            (rows) => new Map(rows.map((row) => [row.native_id, ThreadId.make(row.thread_id)])),
          ),
          Effect.mapError((cause) =>
            botError("Could not read which chats continue Hermes sessions.", cause),
          ),
        );

  const readSessions = Effect.fn("BotService.readSessions")(function* (
    id: BotId,
    options: { readonly limit?: number; readonly id?: string },
  ) {
    const bot = yield* find(id);
    if (bot === null) return yield* botError(`No Hermes profile is named '${id}'.`);
    const remote = yield* hermesRemote;
    const readError = (cause: unknown) =>
      botError(`Could not read @${bot.slug}'s Hermes sessions.`, cause);
    const sessions =
      remote === null
        ? yield* root.pipe(
            Effect.flatMap((hermes) => hermesProfileHome(hermes, bot.id)),
            Effect.flatMap((home) => readHermesSessions(path.join(home, "state.db"), options)),
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.mapError(readError),
          )
        : yield* readRemoteHermesSessions(remote, bot.id, options).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.mapError(readError),
          );
    const bound = yield* boundThreads(sessions.flatMap((session) => session.lineageIds));
    return sessions.map((session): BoundHermesSession => ({
      ...session,
      threadId:
        session.lineageIds
          .map((nativeId) => bound.get(nativeId))
          .findLast((threadId) => threadId !== undefined) ?? null,
    }));
  });

  const listSessions = Effect.fn("BotService.listSessions")(function* (
    id: BotId,
    limit: number = BOT_SESSIONS_DEFAULT_LIMIT,
  ) {
    const sessions = yield* readSessions(id, { limit });
    return sessions.map((session): BotSession => ({
      hermesSessionId: session.id,
      title: session.title,
      source: session.source,
      lastActiveAt: DateTime.formatIso(DateTime.makeUnsafe(session.lastActiveAt * 1000)),
      messageCount: session.messageCount,
      threadId: session.threadId,
      isMain: session.isMain,
    }));
  });

  const findSession = (id: BotId, hermesSessionId: string) =>
    readSessions(id, { id: hermesSessionId }).pipe(Effect.map((sessions) => sessions[0] ?? null));

  const messagesSince = Effect.fn("BotService.messagesSince")(function* (
    id: BotId,
    hermesSessionId: string,
    cursor: HermesMessagesCursor,
  ) {
    const remote = yield* hermesRemote;
    const readError = (cause: unknown) =>
      botError(`Could not read the Hermes messages of @${id}.`, cause);
    if (remote !== null) {
      return yield* readRemoteHermesMessagesSince(remote, id, hermesSessionId, cursor).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.mapError(readError),
      );
    }
    return yield* root.pipe(
      Effect.flatMap((hermes) => hermesProfileHome(hermes, id)),
      Effect.flatMap((home) =>
        readHermesMessagesSince(path.join(home, "state.db"), hermesSessionId, cursor),
      ),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(readError),
    );
  });

  return BotService.of({
    list,
    listWithAvatars,
    avatar,
    find,
    findBySlug,
    listSessions,
    findSession,
    hermesHost: hermesRemote.pipe(Effect.map((remote) => remote?.host ?? null)),
    messagesSince,
  });
});

export const layer = Layer.effect(BotService, make);
