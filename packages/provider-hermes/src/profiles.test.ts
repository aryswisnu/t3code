import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { hermesRoot, readHermesProfiles } from "./profiles.ts";

describe("readHermesProfiles", () => {
  it.effect("lists default, then named profiles with identity, titled from ui_meta", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-hermes-profiles-" });
      const write = (relative: string, text: string) =>
        fs
          .makeDirectory(path.dirname(path.join(root, relative)), { recursive: true })
          .pipe(Effect.andThen(fs.writeFileString(path.join(root, relative), text)));
      yield* write("config.yaml", "model: x\n");
      yield* write(
        "profiles/cto-assistant/profile.yaml",
        "description: CTO work\nui_meta:\n  hermes-bots:\n    title: CTO Assistant\n",
      );
      yield* write("profiles/plain_bot/SOUL.md", "soul");
      // No identity marker: a cron or log side effect, not a profile.
      yield* fs.makeDirectory(path.join(root, "profiles", "ghost", "logs"), { recursive: true });
      // A finished `hermes profile delete` leaves a tombstone beside the folder.
      yield* write("profiles/gone/config.yaml", "model: x\n");
      yield* write("profiles/.deleted/gone", "deleted\n");
      yield* write("profiles/Upper/config.yaml", "model: x\n");
      yield* write("profiles/broken/profile.yaml", ": not yaml : [\n");
      // Hermes looks for avatar.png, then .jpg, then .webp; a folder by that name is no avatar.
      yield* write("assets/avatar.png", "png!");
      yield* write("profiles/plain_bot/assets/avatar.webp", "webp");
      yield* write("profiles/plain_bot/assets/avatar.jpg", "jpeg!!");
      yield* fs.makeDirectory(path.join(root, "profiles", "broken", "assets", "avatar.png"), {
        recursive: true,
      });
      // Seconds since the epoch.
      const at = 1_798_761_600;
      yield* fs.utimes(path.join(root, "assets", "avatar.png"), at, at);
      yield* fs.utimes(path.join(root, "profiles", "plain_bot", "assets", "avatar.jpg"), at, at);

      assert.deepStrictEqual(yield* readHermesProfiles(root), [
        {
          name: "default",
          title: "Hermes",
          avatar: { fileName: "avatar.png", mimeType: "image/png", version: "1798761600000-4" },
        },
        { name: "broken", title: "broken", avatar: null },
        { name: "cto-assistant", title: "CTO Assistant", avatar: null },
        {
          name: "plain_bot",
          title: "plain_bot",
          avatar: { fileName: "avatar.jpg", mimeType: "image/jpeg", version: "1798761600000-6" },
        },
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("finds nothing when Hermes is not set up", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-hermes-missing-" });
      assert.deepStrictEqual(yield* readHermesProfiles(path.join(parent, ".hermes")), []);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("hermesRoot", () => {
  it.effect("is ~/.hermes, HERMES_HOME, or the root above a profile HERMES_HOME", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* hermesRoot({}, "/home/me"), "/home/me/.hermes");
      assert.strictEqual(
        yield* hermesRoot({ HERMES_HOME: " /opt/data " }, "/home/me"),
        "/opt/data",
      );
      assert.strictEqual(yield* hermesRoot({ HERMES_HOME: "~/h" }, "/home/me"), "/home/me/h");
      assert.strictEqual(
        yield* hermesRoot({ HERMES_HOME: "/home/me/.hermes/profiles/cto" }, "/home/me"),
        "/home/me/.hermes",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
