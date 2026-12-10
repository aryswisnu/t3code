import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ProviderInstanceEntry } from "../../providerInstances";
import { hasAvailableCompactionProvider } from "./compaction.logic";

const driverKind = ProviderDriverKind.make("acpRegistry");
const instanceId = ProviderInstanceId.make("acpRegistry_local_qwen");

function provider(commandNames: ReadonlyArray<string>): ProviderInstanceEntry {
  return {
    instanceId,
    driverKind,
    displayName: "Qwen Code",
    enabled: true,
    installed: true,
    status: "ready",
    isDefault: false,
    isAvailable: true,
    snapshot: {
      slashCommands: commandNames.map((name) => ({ name })),
    } as unknown as ServerProvider,
    models: [],
  };
}

describe("hasAvailableCompactionProvider", () => {
  it.each([
    { commands: ["compact"], expected: true },
    // Qwen Code advertises `compress`; the adapter sends it for a compaction.
    { commands: ["compress", "summarize"], expected: true },
    { commands: ["summarize", "plan"], expected: false },
  ])("offers compaction for commands $commands: $expected", ({ commands, expected }) => {
    expect(
      hasAvailableCompactionProvider({
        providers: [provider(commands)],
        driverKind,
        instanceId,
        lockedInstanceId: null,
      }),
    ).toBe(expected);
  });
});
