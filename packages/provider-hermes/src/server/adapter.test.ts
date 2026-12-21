import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";

import { hermesAcpSpawnInput, hermesProfileFor } from "./adapter.ts";

const selection = (model: string) => ({ instanceId: ProviderInstanceId.make("hermes"), model });

describe("hermesAcpSpawnInput", () => {
  it("runs the selected profile as an ACP server", () => {
    assert.deepStrictEqual(
      hermesAcpSpawnInput({ binaryPath: "/bin/hermes" }, "cto-assistant", "/work", { A: "1" }),
      {
        command: "/bin/hermes",
        args: ["-p", "cto-assistant", "acp"],
        cwd: "/work",
        env: { A: "1" },
      },
    );
  });

  it("runs it on the SSH host as one quoted remote command, with ssh starting locally", () => {
    assert.deepStrictEqual(
      hermesAcpSpawnInput({ binaryPath: "hermes", sshHost: "mini" }, "it's", "/work", { A: "1" }),
      {
        command: "ssh",
        args: [
          "-T",
          "-o",
          "BatchMode=yes",
          "-o",
          "ConnectTimeout=10",
          "--",
          "mini",
          `export PATH="$HOME/.local/bin:$PATH"; exec 'hermes' '-p' 'it'\\''s' 'acp'`,
        ],
        cwd: "/work",
        env: { A: "1" },
      },
    );
  });
});

describe("hermesProfileFor", () => {
  it("is the model, with an empty model meaning the default profile", () => {
    assert.strictEqual(hermesProfileFor(selection("edgeprop-security")), "edgeprop-security");
    assert.strictEqual(hermesProfileFor(selection("  ")), "default");
  });
});
