import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { checkHermesProviderStatus } from "./status.ts";

const setUp = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-hermes-status-" });
  const root = path.join(dir, ".hermes");
  yield* fs.makeDirectory(path.join(root, "profiles", "cto-assistant"), { recursive: true });
  yield* fs.writeFileString(path.join(root, "config.yaml"), "model: x\n");
  yield* fs.writeFileString(
    path.join(root, "profiles", "cto-assistant", "profile.yaml"),
    "ui_meta:\n  hermes-bots:\n    title: CTO Assistant\n",
  );
  const binary = path.join(dir, "hermes");
  yield* fs.writeFileString(binary, "#!/bin/sh\necho 'Hermes ACP 1.0.6'\n");
  yield* fs.chmod(binary, 0o755);
  return { dir, root, binary, environment: { HERMES_HOME: root } };
});

describe("checkHermesProviderStatus", () => {
  it.effect("offers each Hermes profile as a model, titled from the profile", () =>
    Effect.gen(function* () {
      const { dir, binary, environment } = yield* setUp;
      const provider = yield* checkHermesProviderStatus(
        { enabled: true, binaryPath: binary, sshHost: "" },
        environment,
        dir,
      );
      assert.strictEqual(provider.status, "ready");
      assert.strictEqual(provider.installed, true);
      assert.strictEqual(provider.version, "1.0.6");
      assert.deepStrictEqual(
        provider.models.map((model) => [model.slug, model.name, model.isDefault === true]),
        [
          ["default", "Hermes", true],
          ["cto-assistant", "CTO Assistant", false],
        ],
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("is unavailable when the hermes binary is missing", () =>
    Effect.gen(function* () {
      const { dir, environment } = yield* setUp;
      const provider = yield* checkHermesProviderStatus(
        { enabled: true, binaryPath: `${dir}/missing-hermes`, sshHost: "" },
        environment,
        dir,
      );
      assert.strictEqual(provider.installed, false);
      assert.strictEqual(provider.status, "error");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
