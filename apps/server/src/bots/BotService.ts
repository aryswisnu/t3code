import {
  BOT_SESSIONS_DEFAULT_LIMIT,
  Bot,
  BotError,
  BotId,
  BotSlug,
  type BotListResult,
  type BotSession,
  ThreadId,
} from "@t3tools/contracts";
import { hermesRoot, readHermesProfiles } from "@t3tools/provider-hermes/profiles";
import {
  type HermesSession,
  hermesProfileHome,
  readHermesSessions,
} from "@t3tools/provider-hermes/sessions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

/** Bots are Hermes profiles: one color, their title's first letter as the avatar. */
export const BOT_COLOR = "#6d28d9";

const isBotSlug = Schema.is(BotSlug);

/** A profile name as an `@slug`: Hermes allows `_` and 64 characters, mentions do not. */
const profileSlug = (name: string) =>
  name.replaceAll("_", "-").replace(/-+/g, "-").slice(0, 40).replace(/-+$/, "");

const botError = (message: string, cause?: unknown) =>
  new BotError({ message, ...(cause === undefined ? {} : { cause }) });

/** A Hermes session with the THOR chat that continues it. */
export interface BoundHermesSession extends HermesSession {
  readonly threadId: ThreadId | null;
}

export class BotService extends Context.Service<
  BotService,
  {
    /** The Hermes profiles, read from disk on every call. */
    readonly list: () => Effect.Effect<BotListResult, BotError>;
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
  }
>()("t3/bots/BotService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const root = Effect.gen(function* () {
    const environment = yield* HostProcess.Environment;
    const homeDirectory = yield* HostProcess.HomeDirectory;
    return yield* hermesRoot(environment, homeDirectory);
  }).pipe(Effect.provideService(Path.Path, path));

  const list = Effect.fn("BotService.list")(function* () {
    const profiles = yield* root.pipe(
      Effect.flatMap(readHermesProfiles),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const seen = new Set<string>();
    const bots: Array<Bot> = [];
    for (const profile of profiles) {
      const slug = profileSlug(profile.name);
      // Two names can share a slug (`a_b`, `a-b`); the first one keeps it.
      if (!isBotSlug(slug) || seen.has(slug)) continue;
      seen.add(slug);
      bots.push({
        id: BotId.make(profile.name),
        slug,
        name: profile.title.slice(0, 80),
        avatar: profile.title.trim().charAt(0).toUpperCase() || "H",
        color: BOT_COLOR,
      });
    }
    return { bots };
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
    const stateDb = path.join(
      yield* root.pipe(
        Effect.flatMap((hermes) => hermesProfileHome(hermes, bot.id)),
        Effect.provideService(Path.Path, path),
      ),
      "state.db",
    );
    const sessions = yield* readHermesSessions(stateDb, options).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.mapError((cause) => botError(`Could not read @${bot.slug}'s Hermes sessions.`, cause)),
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
    }));
  });

  const findSession = (id: BotId, hermesSessionId: string) =>
    readSessions(id, { id: hermesSessionId }).pipe(Effect.map((sessions) => sessions[0] ?? null));

  return BotService.of({ list, find, findBySlug, listSessions, findSession });
});

export const layer = Layer.effect(BotService, make);
