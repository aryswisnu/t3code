import {
  BOT_MEMORY_MAX_BYTES,
  Bot,
  BotError,
  BotId,
  type BotCreateInput,
  type BotDeleteResult,
  type BotListResult,
  type BotMemory,
  type BotMutationResult,
  type BotUpdateInput,
  type ThreadId,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerConfig } from "../config.ts";
import { buildBotInstructions } from "./botInstructions.ts";

interface BotRow {
  readonly bot_id: string;
  readonly slug: string;
  readonly name: string;
  readonly avatar: string;
  readonly color: string;
  readonly role: string;
  readonly home_project_id: string | null;
  readonly home_thread_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const decodeBot = Schema.decodeUnknownEffect(Bot);
const isBotError = Schema.is(BotError);

const botError = (message: string, input?: { botId?: BotId; cause?: unknown }) =>
  new BotError({
    message,
    ...(input?.botId === undefined ? {} : { botId: input.botId }),
    ...(input?.cause === undefined ? {} : { cause: input.cause }),
  });

export class BotService extends Context.Service<
  BotService,
  {
    readonly list: () => Effect.Effect<BotListResult, BotError>;
    readonly find: (id: BotId) => Effect.Effect<Bot | null, BotError>;
    readonly findBySlug: (slug: string) => Effect.Effect<Bot | null, BotError>;
    readonly create: (input: BotCreateInput) => Effect.Effect<BotMutationResult, BotError>;
    readonly update: (input: BotUpdateInput) => Effect.Effect<BotMutationResult, BotError>;
    /** Removes the bot and its memory folder. Its threads stay, without the persona. */
    readonly delete: (id: BotId) => Effect.Effect<BotDeleteResult, BotError>;
    readonly setHomeThread: (id: BotId, threadId: ThreadId) => Effect.Effect<Bot, BotError>;
    readonly readMemory: (id: BotId) => Effect.Effect<BotMemory, BotError>;
    readonly writeMemory: (id: BotId, text: string) => Effect.Effect<BotMemory, BotError>;
    /** The role, memory and memory rules for a bot thread, read fresh; null for a deleted bot. */
    readonly instructions: (id: BotId) => Effect.Effect<string | null, BotError>;
  }
>()("t3/bots/BotService") {}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const { stateDir } = yield* ServerConfig;
  const botsDir = path.join(stateDir, "bots");
  // Server-minted ids only, so they are safe as folder names.
  const memoryDir = (id: BotId) => path.join(botsDir, id);
  const memoryPath = (id: BotId) => path.join(memoryDir(id), "MEMORY.md");

  const sqlError = (message: string, botId?: BotId) => (cause: unknown) =>
    botError(message, { ...(botId === undefined ? {} : { botId }), cause });

  const decodeRow = (row: BotRow) =>
    decodeBot({
      id: row.bot_id,
      slug: row.slug,
      name: row.name,
      avatar: row.avatar,
      color: row.color,
      role: row.role,
      homeProjectId: row.home_project_id,
      homeThreadId: row.home_thread_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }).pipe(Effect.mapError(sqlError("Could not decode a stored bot.")));

  const selectWhere = (where: "id" | "slug", value: string) =>
    (where === "id"
      ? sql<BotRow>`SELECT * FROM bots WHERE bot_id = ${value}`
      : sql<BotRow>`SELECT * FROM bots WHERE slug = ${value}`
    ).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(sqlError("Could not load the bot.")),
      Effect.flatMap((rows) => (rows[0] === undefined ? Effect.succeed(null) : decodeRow(rows[0]))),
    );

  const find = (id: BotId) => selectWhere("id", id);
  const findBySlug = (slug: string) => selectWhere("slug", slug);

  const load = Effect.fn("BotService.load")(function* (id: BotId) {
    const bot = yield* find(id);
    if (bot === null) return yield* botError("Bot not found.", { botId: id });
    return bot;
  });

  const requireFreeSlug = Effect.fn("BotService.requireFreeSlug")(function* (
    slug: string,
    self?: BotId,
  ) {
    const owner = yield* findBySlug(slug);
    if (owner !== null && owner.id !== self) {
      return yield* botError(`Another bot already uses @${slug}.`, { botId: owner.id });
    }
  });

  const save = (bot: Bot) =>
    sql`
      INSERT INTO bots ${sql.insert({
        bot_id: bot.id,
        slug: bot.slug,
        name: bot.name,
        avatar: bot.avatar,
        color: bot.color,
        role: bot.role,
        home_project_id: bot.homeProjectId,
        home_thread_id: bot.homeThreadId,
        created_at: bot.createdAt,
        updated_at: bot.updatedAt,
      })}
      ON CONFLICT (bot_id) DO UPDATE SET
        slug = excluded.slug,
        name = excluded.name,
        avatar = excluded.avatar,
        color = excluded.color,
        role = excluded.role,
        home_project_id = excluded.home_project_id,
        home_thread_id = excluded.home_thread_id,
        updated_at = excluded.updated_at
    `.pipe(Effect.mapError(sqlError("Could not save the bot.", bot.id)), Effect.as(bot));

  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

  const readMemoryText = (id: BotId) =>
    fs.readFileString(memoryPath(id)).pipe(
      Effect.catchTags({
        PlatformError: (error) =>
          error.reason._tag === "NotFound" ? Effect.succeed("") : Effect.fail(error),
      }),
      Effect.mapError(sqlError("Could not read the bot's memory.", id)),
    );

  return BotService.of({
    list: Effect.fn("BotService.list")(function* () {
      const rows = yield* sql<BotRow>`SELECT * FROM bots ORDER BY created_at ASC, bot_id ASC`.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(sqlError("Could not list bots.")),
      );
      return { bots: yield* Effect.forEach(rows, decodeRow) };
    }),
    find,
    findBySlug,
    create: Effect.fn("BotService.create")(function* (input) {
      const id = BotId.make(`bot_${yield* random.uuidV4()}`);
      const at = yield* now;
      const bot = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* requireFreeSlug(input.slug);
            return yield* save({
              id,
              slug: input.slug,
              name: input.name,
              avatar: input.avatar,
              color: input.color,
              role: input.role,
              homeProjectId: input.homeProjectId ?? null,
              homeThreadId: null,
              createdAt: at,
              updatedAt: at,
            });
          }),
        )
        .pipe(
          Effect.mapError((error) =>
            isBotError(error) ? error : sqlError("Could not create the bot.")(error),
          ),
        );
      yield* fs
        .makeDirectory(memoryDir(id), { recursive: true })
        .pipe(Effect.mapError(sqlError("Could not create the bot's memory folder.", id)));
      return { bot };
    }),
    update: Effect.fn("BotService.update")(function* (input) {
      const at = yield* now;
      const bot = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            const current = yield* load(input.id);
            if (input.slug !== undefined) yield* requireFreeSlug(input.slug, input.id);
            const homeProjectChanged =
              input.homeProjectId !== undefined && input.homeProjectId !== current.homeProjectId;
            return yield* save({
              ...current,
              ...(input.slug === undefined ? {} : { slug: input.slug }),
              ...(input.name === undefined ? {} : { name: input.name }),
              ...(input.avatar === undefined ? {} : { avatar: input.avatar }),
              ...(input.color === undefined ? {} : { color: input.color }),
              ...(input.role === undefined ? {} : { role: input.role }),
              ...(input.homeProjectId === undefined ? {} : { homeProjectId: input.homeProjectId }),
              // The home chat lives in its project; a new project gets a new chat on next open.
              ...(homeProjectChanged ? { homeThreadId: null } : {}),
              updatedAt: at,
            });
          }),
        )
        .pipe(
          Effect.mapError((error) =>
            isBotError(error) ? error : sqlError("Could not update the bot.", input.id)(error),
          ),
        );
      return { bot };
    }),
    delete: Effect.fn("BotService.delete")(function* (id) {
      yield* sql`DELETE FROM bots WHERE bot_id = ${id}`.pipe(
        Effect.mapError(sqlError("Could not delete the bot.", id)),
      );
      yield* fs
        .remove(memoryDir(id), { recursive: true, force: true })
        .pipe(Effect.mapError(sqlError("Could not remove the bot's memory folder.", id)));
      return { id };
    }),
    setHomeThread: Effect.fn("BotService.setHomeThread")(function* (id, threadId) {
      const current = yield* load(id);
      return yield* save({ ...current, homeThreadId: threadId, updatedAt: yield* now });
    }),
    readMemory: Effect.fn("BotService.readMemory")(function* (id) {
      yield* load(id);
      return { id, text: yield* readMemoryText(id) };
    }),
    writeMemory: Effect.fn("BotService.writeMemory")(function* (id, text) {
      if (Buffer.byteLength(text, "utf8") > BOT_MEMORY_MAX_BYTES) {
        return yield* botError(
          `Bot memory is limited to ${BOT_MEMORY_MAX_BYTES} bytes. Shorten it and write again.`,
          { botId: id },
        );
      }
      yield* load(id);
      const target = memoryPath(id);
      const staging = `${target}.tmp`;
      yield* fs
        .makeDirectory(memoryDir(id), { recursive: true })
        .pipe(
          Effect.andThen(fs.writeFileString(staging, text)),
          Effect.andThen(fs.rename(staging, target)),
          Effect.mapError(sqlError("Could not write the bot's memory.", id)),
        );
      return { id, text };
    }),
    instructions: Effect.fn("BotService.instructions")(function* (id) {
      const bot = yield* find(id);
      if (bot === null) return null;
      return buildBotInstructions(bot, yield* readMemoryText(id));
    }),
  });
});

export const layer = Layer.effect(BotService, make);
