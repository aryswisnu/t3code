import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { BotId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpRouter } from "effect/http";

import * as AssetSigner from "../assets/AssetSigner.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { layerAssetRoute } from "../http.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { listBotsWithAvatarUrls } from "./BotAvatars.ts";
import * as BotService from "./BotService.ts";

const DEFAULT_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
const RESEARCHER_WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 9, 8, 7]);

// A fake Hermes root: the default profile and `researcher` have avatars, `cto` has none.
const hermesHome = Layer.effect(
  HostProcess.Environment,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-avatars-" });
    yield* fs.writeFileString(path.join(root, "config.yaml"), "model: x\n");
    yield* fs.makeDirectory(path.join(root, "assets"));
    yield* fs.writeFile(path.join(root, "assets", "avatar.png"), DEFAULT_PNG);
    yield* fs.makeDirectory(path.join(root, "profiles", "cto"), { recursive: true });
    yield* fs.writeFileString(path.join(root, "profiles", "cto", "SOUL.md"), "soul");
    yield* fs.makeDirectory(path.join(root, "profiles", "researcher", "assets"), {
      recursive: true,
    });
    yield* fs.writeFileString(path.join(root, "profiles", "researcher", "SOUL.md"), "soul");
    yield* fs.writeFile(
      path.join(root, "profiles", "researcher", "assets", "avatar.webp"),
      RESEARCHER_WEBP,
    );
    return { HERMES_HOME: root };
  }),
);

const layerConfig = ServerConfig.ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-bot-avatars-config-",
});

const layer = Layer.mergeAll(
  BotService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        SqlitePersistence.layerMemory,
        hermesHome,
        ServerSettings.ServerSettingsService.layerTest(),
      ),
    ),
  ),
  AssetSigner.layer.pipe(
    Layer.provideMerge(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
  ),
  layerConfig,
  NodeHttpPlatform.layer,
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

it.layer(layer)("bot avatars", (it) => {
  it.effect("signs an avatar URL per bot with an image, and serves its bytes", () =>
    Effect.gen(function* () {
      const { bots } = yield* listBotsWithAvatarUrls();
      assert.deepStrictEqual(
        bots.map((bot) => [bot.id, bot.avatar, bot.avatarUrl !== undefined]),
        [
          ["default", "H", true],
          ["cto", "C", false],
          ["researcher", "R", true],
        ],
      );
      const [defaultBot, , researcher] = bots;
      assert.match(defaultBot!.avatarUrl!, /^\/api\/assets\/[^/]+\/avatar\.png$/);
      assert.match(researcher!.avatarUrl!, /^\/api\/assets\/[^/]+\/avatar\.webp$/);
      // Stable while the file is unchanged, so the browser reuses its cached image.
      assert.strictEqual(
        (yield* listBotsWithAvatarUrls()).bots[0]!.avatarUrl,
        defaultBot!.avatarUrl,
      );

      const context = yield* Effect.context<
        BotService.BotService | AssetSigner.AssetSigner | ServerConfig.ServerConfig
      >();
      const { handler, dispose } = HttpRouter.toWebHandler(
        layerAssetRoute.pipe(Layer.provideMerge(Layer.succeedContext(context))),
        { disableLogger: true },
      );
      yield* Effect.addFinalizer(() => Effect.promise(dispose));
      // The route needs every asset kind's services; a bot avatar reads only those provided.
      const serve = handler as (request: Request) => Promise<Response>;
      const get = (url: string, headers: Record<string, string> = {}) =>
        Effect.promise(() => serve(new Request(`http://localhost${url}`, { headers })));

      const image = yield* get(researcher!.avatarUrl!);
      assert.strictEqual(image.status, 200);
      assert.strictEqual(image.headers.get("content-type"), "image/webp");
      assert.deepStrictEqual(
        new Uint8Array(yield* Effect.promise(() => image.arrayBuffer())),
        RESEARCHER_WEBP,
      );
      const etag = image.headers.get("etag");
      assert.isNotNull(etag);
      const unchanged = yield* get(researcher!.avatarUrl!, { "if-none-match": etag! });
      assert.strictEqual(unchanged.status, 304);

      const png = yield* get(defaultBot!.avatarUrl!);
      assert.strictEqual(png.headers.get("content-type"), "image/png");
      assert.deepStrictEqual(
        new Uint8Array(yield* Effect.promise(() => png.arrayBuffer())),
        DEFAULT_PNG,
      );

      // A removed avatar is gone at once, though its signed URL has not expired.
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { HERMES_HOME: root } = yield* HostProcess.Environment;
      yield* fs.remove(path.join(root!, "profiles", "researcher", "assets", "avatar.webp"));
      assert.strictEqual((yield* get(researcher!.avatarUrl!)).status, 404);
      assert.isNull(yield* (yield* BotService.BotService).avatar(BotId.make("cto")));
      // A tampered token is refused.
      assert.strictEqual(
        (yield* get(defaultBot!.avatarUrl!.replace(/\.[^./]+\//, ".x/"))).status,
        404,
      );
    }).pipe(Effect.scoped),
  );
});
