import { Bot, BotError, BotId, BotSlug, type BotListResult, ThreadId } from "@t3tools/contracts";
import { hermesRoot, readHermesProfiles } from "@t3tools/provider-hermes/profiles";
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

export class BotService extends Context.Service<
  BotService,
  {
    /** The Hermes profiles, read from disk on every call. */
    readonly list: () => Effect.Effect<BotListResult, BotError>;
    readonly find: (id: BotId) => Effect.Effect<Bot | null, BotError>;
    readonly findBySlug: (slug: string) => Effect.Effect<Bot | null, BotError>;
    readonly setHomeThread: (id: BotId, threadId: ThreadId) => Effect.Effect<Bot, BotError>;
  }
>()("t3/bots/BotService") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  // The `bots` table only maps a profile to its home chat; its other columns mirror the profile.
  const homeThreads = sql<{ readonly bot_id: string; readonly home_thread_id: string | null }>`
    SELECT bot_id, home_thread_id FROM bots
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => new Map(rows.map((row) => [row.bot_id, row.home_thread_id]))),
    Effect.mapError((cause) => botError("Could not read the bots' home chats.", cause)),
  );

  const list = Effect.fn("BotService.list")(function* () {
    const environment = yield* HostProcess.Environment;
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const profiles = yield* hermesRoot(environment, homeDirectory).pipe(
      Effect.flatMap(readHermesProfiles),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const homes = yield* homeThreads;
    const seen = new Set<string>();
    const bots: Array<Bot> = [];
    for (const profile of profiles) {
      const slug = profileSlug(profile.name);
      // Two names can share a slug (`a_b`, `a-b`); the first one keeps it.
      if (!isBotSlug(slug) || seen.has(slug)) continue;
      seen.add(slug);
      const home = homes.get(profile.name);
      bots.push({
        id: BotId.make(profile.name),
        slug,
        name: profile.title.slice(0, 80),
        avatar: profile.title.trim().charAt(0).toUpperCase() || "H",
        color: BOT_COLOR,
        homeThreadId: home == null ? null : ThreadId.make(home),
      });
    }
    return { bots };
  });

  const find = (id: BotId) =>
    list().pipe(Effect.map(({ bots }) => bots.find((bot) => bot.id === id) ?? null));
  const findBySlug = (slug: string) =>
    list().pipe(Effect.map(({ bots }) => bots.find((bot) => bot.slug === slug) ?? null));

  const setHomeThread = Effect.fn("BotService.setHomeThread")(function* (
    id: BotId,
    threadId: ThreadId,
  ) {
    const bot = yield* find(id);
    if (bot === null) return yield* botError(`No Hermes profile is named '${id}'.`);
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* sql
      .withTransaction(
        // Rows from bots made in T3 before Hermes may hold the slug; they no longer list.
        sql`DELETE FROM bots WHERE slug = ${bot.slug} AND bot_id <> ${bot.id}`.pipe(
          Effect.andThen(
            sql`
              INSERT INTO bots ${sql.insert({
                bot_id: bot.id,
                slug: bot.slug,
                name: bot.name,
                avatar: bot.avatar,
                color: bot.color,
                role: "",
                home_project_id: null,
                home_thread_id: threadId,
                created_at: at,
                updated_at: at,
              })}
              ON CONFLICT (bot_id) DO UPDATE SET
                slug = excluded.slug,
                name = excluded.name,
                home_thread_id = excluded.home_thread_id,
                updated_at = excluded.updated_at
            `,
          ),
        ),
      )
      .pipe(Effect.mapError((cause) => botError("Could not save the bot's home chat.", cause)));
    return { ...bot, homeThreadId: threadId };
  });

  return BotService.of({ list, find, findBySlug, setHomeThread });
});

export const layer = Layer.effect(BotService, make);
