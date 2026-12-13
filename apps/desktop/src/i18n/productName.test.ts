// oxlint-disable effecttsgo/node-builtin-import -- a plain test that reads the committed catalogs.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

const translationsDir = NodePath.join(import.meta.dirname, "translations");

describe("product name in desktop catalogs", () => {
  it.each(NodeFS.readdirSync(translationsDir))("%s names the app THOR Agent", (file) => {
    const catalog = NodeFS.readFileSync(NodePath.join(translationsDir, file), "utf8");
    expect(catalog).not.toMatch(/T3[ -]Code/);
    expect(catalog).toContain("THOR Agent");
  });
});
