// @effect-diagnostics nodeBuiltinImport:off - a plain test that reads the committed catalogs.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

const translationsDir = NodePath.join(import.meta.dirname, "translations");
const repoRoot = NodePath.join(import.meta.dirname, "../../../..");
const OLD_NAME = /T3[ -]Code/;

function readCatalog(file: string): Record<string, unknown> {
  return JSON.parse(NodeFS.readFileSync(NodePath.join(translationsDir, file), "utf8"));
}

function textSegments(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textSegments);
  return [];
}

function readSources(dir: string): string {
  return NodeFS.readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => NodeFS.readFileSync(NodePath.join(dir, file), "utf8"))
    .join("\n");
}

// Shared packages also ship to mobile. The GNOME extension name and the server's
// "T3 Code · " link label are data that this rename does not change.
const KEPT_NAMES = ["T3 Code SnapShots", "T3 Code · "];
const sharedPackageSources = [
  readSources(NodePath.join(repoRoot, "packages/shared/src")),
  readSources(NodePath.join(repoRoot, "packages/client-runtime/src")),
].join("\n");

describe("product name in web catalogs", () => {
  const english = readCatalog("en.json");

  it("names the app THOR Agent in every message that web or desktop sources own", () => {
    const leftovers = Object.values(english)
      .flatMap(textSegments)
      .filter((segment) => OLD_NAME.test(segment))
      .filter(
        (segment) =>
          !KEPT_NAMES.some((name) => segment.includes(name)) &&
          !sharedPackageSources.includes(segment),
      );
    expect(leftovers).toEqual([]);
  });

  it.each(NodeFS.readdirSync(translationsDir).filter((file) => file !== "en.json"))(
    "%s keeps the old name only where English keeps it",
    (file) => {
      const catalog = readCatalog(file);
      const leftovers = Object.entries(catalog)
        .filter(([, value]) => textSegments(value).some((segment) => OLD_NAME.test(segment)))
        .filter(([key]) => !textSegments(english[key]).some((segment) => OLD_NAME.test(segment)))
        .map(([key]) => key);
      expect(leftovers).toEqual([]);
    },
  );
});
