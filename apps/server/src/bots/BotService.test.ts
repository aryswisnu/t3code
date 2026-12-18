import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BOT_MEMORY_MAX_BYTES, ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerConfig } from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as BotService from "./BotService.ts";

const layer = BotService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      SqlitePersistence.layerMemory,
      NodeCrypto.layer,
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-bots-test-" }),
    ),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const input = {
  slug: "release-bot",
  name: "Release Bot",
  avatar: "🚀",
  color: "#7c3aed",
  role: "You cut releases.",
};

const memoryPath = (id: string) =>
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig;
    const path = yield* Path.Path;
    return path.join(stateDir, "bots", id, "MEMORY.md");
  });

it.layer(layer)("BotService", (it) => {
  it.effect("creates, lists, updates and deletes bots", () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const { bot } = yield* bots.create(input);
      assert.strictEqual(bot.slug, "release-bot");
      assert.strictEqual(bot.homeProjectId, null);
      assert.strictEqual(bot.homeThreadId, null);
      assert.deepStrictEqual(
        (yield* bots.list()).bots.map((b) => b.id),
        [bot.id],
      );

      const updated = yield* bots.update({ id: bot.id, name: "Shipper", role: "Ship it." });
      assert.strictEqual(updated.bot.name, "Shipper");
      assert.strictEqual(updated.bot.role, "Ship it.");
      assert.strictEqual(updated.bot.slug, "release-bot");
      assert.strictEqual((yield* bots.findBySlug("release-bot"))?.id, bot.id);

      yield* bots.delete(bot.id);
      assert.strictEqual(yield* bots.find(bot.id), null);
      assert.deepStrictEqual((yield* bots.list()).bots, []);
    }),
  );

  it.effect("refuses a slug another bot uses, on create and on rename", () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const first = yield* bots.create({ ...input, slug: "dup" });
      const second = yield* bots.create({ ...input, slug: "other" });
      const created = yield* Effect.flip(bots.create({ ...input, slug: "dup" }));
      assert.include(created.message, "@dup");
      const renamed = yield* Effect.flip(bots.update({ id: second.bot.id, slug: "dup" }));
      assert.include(renamed.message, "@dup");
      // Keeping its own slug is not a clash.
      yield* bots.update({ id: first.bot.id, slug: "dup", name: "Same" });
    }),
  );

  it.effect("keeps memory in a file that delete removes", () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const fs = yield* FileSystem.FileSystem;
      const { bot } = yield* bots.create({ ...input, slug: "memo" });
      assert.strictEqual((yield* bots.readMemory(bot.id)).text, "");

      yield* bots.writeMemory(bot.id, "- likes tabs");
      const file = yield* memoryPath(bot.id);
      assert.strictEqual(yield* fs.readFileString(file), "- likes tabs");
      assert.strictEqual((yield* bots.readMemory(bot.id)).text, "- likes tabs");
      assert.include((yield* bots.instructions(bot.id)) ?? "", "- likes tabs");

      yield* bots.delete(bot.id);
      assert.isFalse(yield* fs.exists(file));
      assert.strictEqual(yield* bots.instructions(bot.id), null);
    }),
  );

  it.effect("rejects memory over the size cap and keeps the old memory", () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const { bot } = yield* bots.create({ ...input, slug: "capped" });
      yield* bots.writeMemory(bot.id, "kept");
      const error = yield* Effect.flip(
        bots.writeMemory(bot.id, "x".repeat(BOT_MEMORY_MAX_BYTES + 1)),
      );
      assert.include(error.message, String(BOT_MEMORY_MAX_BYTES));
      assert.strictEqual((yield* bots.readMemory(bot.id)).text, "kept");
    }),
  );

  it.effect("drops the home chat when the home project changes", () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const { bot } = yield* bots.create({
        ...input,
        slug: "homer",
        homeProjectId: ProjectId.make("project:a"),
      });
      const withHome = yield* bots.setHomeThread(bot.id, ThreadId.make("thread:home"));
      assert.strictEqual(withHome.homeThreadId, "thread:home");
      const same = yield* bots.update({ id: bot.id, homeProjectId: ProjectId.make("project:a") });
      assert.strictEqual(same.bot.homeThreadId, "thread:home");
      const moved = yield* bots.update({ id: bot.id, homeProjectId: ProjectId.make("project:b") });
      assert.strictEqual(moved.bot.homeThreadId, null);
    }),
  );
});
