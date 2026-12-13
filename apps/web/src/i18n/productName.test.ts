// oxlint-disable effecttsgo/node-builtin-import -- a plain test that reads the committed catalogs.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

const translationsDir = NodePath.join(import.meta.dirname, "translations");
const OLD_NAME = /T3[ -]Code/;

function readCatalog(file: string): Record<string, unknown> {
  return JSON.parse(NodeFS.readFileSync(NodePath.join(translationsDir, file), "utf8"));
}

function textSegments(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textSegments);
  return [];
}

// The GNOME extension name and the server's "T3 Code · " link label are data that this
// rename does not change.
const KEPT_NAMES = ["T3 Code SnapShots", "T3 Code · "];

describe("product name in web catalogs", () => {
  const english = readCatalog("en.json");

  it("names the app THOR Agent in every message, shared-package messages included", () => {
    const leftovers = Object.values(english)
      .flatMap(textSegments)
      .filter((segment) => OLD_NAME.test(segment))
      .filter((segment) => !KEPT_NAMES.some((name) => segment.includes(name)));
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
