import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  BOT_MEMORY_MAX_BYTES,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BotService from "../../../bots/BotService.ts";
import { ServerConfig } from "../../../config.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { botMemory } from "./handlers.ts";

const layer = BotService.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      SqlitePersistence.layerMemory,
      NodeCrypto.layer,
      ServerConfig.layerTest(process.cwd(), { prefix: "t3-bot-memory-tool-" }),
    ),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const createBot = (slug: string) =>
  Effect.gen(function* () {
    const bots = yield* BotService.BotService;
    const { bot } = yield* bots.create({
      slug,
      name: "Scout",
      avatar: "🔭",
      color: "#0ea5e9",
      role: "Research things.",
    });
    return bot;
  });

const scopeWith = (
  capabilities: ReadonlyArray<McpInvocationContext.McpCapability>,
  thread: boolean,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-test"),
  capabilities: new Set(capabilities),
  issuedAt: 0,
  requestNamespace: "test",
  thread: thread
    ? {
        threadId: ThreadId.make("thread-test"),
        providerSessionId: "session-test",
        providerInstanceId: ProviderInstanceId.make("codex"),
      }
    : undefined,
  client: undefined,
});

const visibleTo = (scope: McpInvocationContext.McpInvocationScope) =>
  Effect.sync(McpInvocationContext.botThreadsOnly).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
  );

it.layer(layer)("bot_memory", (it) => {
  it.effect("replaces and reads the calling bot's memory", () =>
    Effect.gen(function* () {
      const bot = yield* createBot("scout-a");
      assert.deepStrictEqual(yield* botMemory(bot.id, { action: "read" }), { text: "", bytes: 0 });
      const replaced = yield* botMemory(bot.id, { action: "replace", text: "- Likes tables." });
      assert.strictEqual(replaced.text, "- Likes tables.");
      const read = yield* botMemory(bot.id, { action: "read" });
      assert.deepStrictEqual(read, { text: "- Likes tables.", bytes: 15 });
      const bots = yield* BotService.BotService;
      assert.include(yield* bots.instructions(bot.id), "- Likes tables.");
    }),
  );

  it.effect("refuses a thread without a bot", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(botMemory(undefined, { action: "read" }));
      assert.strictEqual(error.code, "capability_denied");
      assert.include(error.message, "bot's thread");
    }),
  );

  it.effect("refuses memory over the cap and keeps the old memory", () =>
    Effect.gen(function* () {
      const bot = yield* createBot("scout-b");
      yield* botMemory(bot.id, { action: "replace", text: "keep me" });
      const error = yield* Effect.flip(
        botMemory(bot.id, { action: "replace", text: "x".repeat(BOT_MEMORY_MAX_BYTES + 1) }),
      );
      assert.strictEqual(error.code, "invalid_request");
      assert.include(error.message, String(BOT_MEMORY_MAX_BYTES));
      assert.strictEqual((yield* botMemory(bot.id, { action: "read" })).text, "keep me");
      const missing = yield* Effect.flip(botMemory(bot.id, { action: "replace" }));
      assert.strictEqual(missing.code, "invalid_request");
    }),
  );

  it.effect("is listed only for bot threads", () =>
    Effect.gen(function* () {
      assert.isTrue(yield* visibleTo(scopeWith(["orchestration", "bot"], true)));
      assert.isFalse(yield* visibleTo(scopeWith(["orchestration"], true)));
      assert.isFalse(yield* visibleTo(scopeWith(["orchestration", "bot"], false)));
    }),
  );
});
