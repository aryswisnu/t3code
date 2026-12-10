import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveProviderInstanceEntries } from "../../providerInstances";
import { lowestQuotaWindow, quotaSwitchSuggestion } from "./modelPickerQuota.logic";

const now = Date.parse("2026-12-10T12:00:00.000Z");
const later = "2026-12-10T14:00:00.000Z";

function provider(
  id: string,
  driver: string,
  windows: ReadonlyArray<Partial<ServerProviderUsageWindow> & { usedPercent: number }>,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make(driver),
    displayName: id,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-10T11:59:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-12-10T11:59:00.000Z",
      windows: windows.map((window, index) => ({
        id: `w${index}`,
        kind: "session",
        label: `Window ${index}`,
        resetsAt: later,
        ...window,
      })),
    },
    ...overrides,
  };
}

function suggest(...providers: ServerProvider[]) {
  const entries = deriveProviderInstanceEntries(providers);
  return quotaSwitchSuggestion(entries[0]!, entries, now);
}

describe("lowestQuotaWindow", () => {
  it("picks the account-wide window with the least left", () => {
    expect(
      lowestQuotaWindow(
        provider("a", "claudeAgent", [
          { label: "Session", usedPercent: 40 },
          { label: "Weekly", usedPercent: 92 },
          { label: "Weekly · Opus", usedPercent: 100, modelIds: ["claude-opus"] },
          { label: "Old", usedPercent: 100, resetsAt: "2026-12-10T11:00:00.000Z" },
        ]),
        now,
      ),
    ).toEqual({ label: "Weekly", remainingPercent: 8 });
  });

  it("ignores limits the provider could not read", () => {
    expect(
      lowestQuotaWindow(
        provider("a", "claudeAgent", [{ usedPercent: 95 }], {
          usageLimits: {
            checkedAt: "2026-12-10T11:59:00.000Z",
            windows: [{ id: "s", kind: "session", label: "Session", usedPercent: 95 }],
            unavailable: { reason: "probeFailed" },
          },
        }),
        now,
      ),
    ).toBeNull();
  });
});

describe("quotaSwitchSuggestion", () => {
  it("suggests the same-driver account with the most left when the selected one is low", () => {
    const suggestion = suggest(
      provider("personal", "claudeAgent", [{ label: "Session", usedPercent: 92 }]),
      provider("codex", "codex", [{ usedPercent: 0 }]),
      provider("edgeprop", "claudeAgent", [{ usedPercent: 13 }]),
      provider("spare", "claudeAgent", [{ usedPercent: 50 }]),
    );
    expect(suggestion).toMatchObject({
      low: { label: "Session", remainingPercent: 8 },
      alternative: { instanceId: "edgeprop" },
      alternativeRemainingPercent: 87,
    });
  });

  it("stays quiet at exactly 15% left", () => {
    expect(
      suggest(
        provider("personal", "claudeAgent", [{ usedPercent: 85 }]),
        provider("edgeprop", "claudeAgent", [{ usedPercent: 0 }]),
      ),
    ).toBeNull();
  });

  it("suggests at 14% left", () => {
    expect(
      suggest(
        provider("personal", "claudeAgent", [{ usedPercent: 86 }]),
        provider("edgeprop", "claudeAgent", [{ usedPercent: 0 }]),
      )?.low.remainingPercent,
    ).toBe(14);
  });

  it("needs at least 30% left on the alternative", () => {
    const low = provider("personal", "claudeAgent", [{ usedPercent: 95 }]);
    expect(suggest(low, provider("edgeprop", "claudeAgent", [{ usedPercent: 71 }]))).toBeNull();
    expect(
      suggest(low, provider("edgeprop", "claudeAgent", [{ usedPercent: 70 }]))
        ?.alternativeRemainingPercent,
    ).toBe(30);
  });

  it("judges the alternative by its own lowest window", () => {
    expect(
      suggest(
        provider("personal", "claudeAgent", [{ usedPercent: 95 }]),
        provider("edgeprop", "claudeAgent", [{ usedPercent: 0 }, { usedPercent: 80 }]),
      ),
    ).toBeNull();
  });

  it("never suggests another driver or an unusable account", () => {
    const low = provider("personal", "claudeAgent", [{ usedPercent: 95 }]);
    expect(suggest(low, provider("codex", "codex", [{ usedPercent: 0 }]))).toBeNull();
    expect(
      suggest(low, provider("edgeprop", "claudeAgent", [{ usedPercent: 0 }], { enabled: false })),
    ).toBeNull();
    expect(
      suggest(
        low,
        provider("edgeprop", "claudeAgent", [{ usedPercent: 0 }], { usageLimits: undefined }),
      ),
    ).toBeNull();
  });
});
