import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BotId, ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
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
  Layer.provideMerge(Layer.mergeAll(SqlitePersistence.layerMemory, hermesHome)),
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
          homeThreadId: null,
        },
        {
          id: BotId.make("cto_assistant"),
          slug: "cto-assistant",
          name: "CTO Assistant",
          avatar: "C",
          color: BotService.BOT_COLOR,
          homeThreadId: null,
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

  it.effect("remembers each profile's home chat", () =>
    Effect.gen(function* () {
      const bots = yield* BotService.BotService;
      const id = BotId.make("cto_assistant");
      const bot = yield* bots.setHomeThread(id, ThreadId.make("thread-home"));
      assert.strictEqual(bot.homeThreadId, "thread-home");
      assert.strictEqual((yield* bots.find(id))?.homeThreadId, "thread-home");
      yield* bots.setHomeThread(id, ThreadId.make("thread-home-2"));
      assert.strictEqual((yield* bots.find(id))?.homeThreadId, "thread-home-2");
      assert.strictEqual(yield* bots.find(BotId.make("missing")), null);
    }),
  );
});
