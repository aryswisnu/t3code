// Re-signs a built THOR Agent.app with the local self-signed identity so its
// designated requirement stays stable across builds (keychain and updater trust it).
import * as NodeModule from "node:module";

// @electron/osx-sign is not a direct dependency; reach it through electron-builder's own tree.
const fromRepo = NodeModule.createRequire(
  new URL("../../apps/desktop/package.json", import.meta.url),
);
const fromBuilder = NodeModule.createRequire(fromRepo.resolve("electron-builder"));
const fromLib = NodeModule.createRequire(fromBuilder.resolve("app-builder-lib"));
const { sign } = await import(fromLib.resolve("@electron/osx-sign"));

const [app, identity] = process.argv.slice(2);
if (!app || !identity) {
  console.error("usage: node scripts/arys/thor-sign.mjs <app> <sha1-identity>");
  process.exit(2);
}
await sign({
  app,
  identity,
  platform: "darwin",
  identityValidation: false,
  preAutoEntitlements: false,
  optionsForFile: () => ({ hardenedRuntime: false }),
});
