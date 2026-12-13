// oxlint-disable effecttsgo/node-builtin-import -- a plain test that reads the committed sources.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

const serverSrc = NodePath.join(import.meta.dirname, "..");
const OLD_NAME = /T3 Code/;

// Terminal output of the CLI and the database errors shown in the app.
const userFacingSources = [
  ...NodeFS.readdirSync(import.meta.dirname)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .map((file) => `cli/${file}`),
  "orchestration-v2/UserFacingErrors.ts",
];

describe("product name in user-facing server text", () => {
  it.each(userFacingSources)("%s names the app THOR Agent outside comments", (file) => {
    const leftovers = NodeFS.readFileSync(NodePath.join(serverSrc, file), "utf8")
      .split("\n")
      .filter((line) => OLD_NAME.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line));
    expect(leftovers).toEqual([]);
  });
});
