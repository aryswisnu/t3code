import { describe, expect, it } from "vite-plus/test";

import { lowSidebarUsageWindow, type SidebarUsageWindow } from "./sidebarUsageSnippet.logic";

const usageWindow = (key: string, remainingPercent: number): SidebarUsageWindow => ({
  key,
  label: key,
  remainingPercent,
  window: { id: key, kind: "session", label: key, usedPercent: 100 - remainingPercent },
});

describe("lowSidebarUsageWindow", () => {
  it("picks the emptiest window once it is under 20% left", () => {
    expect(lowSidebarUsageWindow([usageWindow("session", 15), usageWindow("weekly", 7)])?.key).toBe(
      "weekly",
    );
    expect(lowSidebarUsageWindow([usageWindow("session", 19)])?.key).toBe("session");
  });

  it("stays quiet at 20% left or more", () => {
    expect(lowSidebarUsageWindow([usageWindow("session", 20), usageWindow("weekly", 64)])).toBe(
      null,
    );
    expect(lowSidebarUsageWindow([])).toBe(null);
  });
});
