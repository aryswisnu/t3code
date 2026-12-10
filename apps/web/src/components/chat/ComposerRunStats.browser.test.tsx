import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { ComposerRunStats } from "./ComposerRunStats";
import type { ComposerRunStats as ComposerRunStatsValue } from "./composerRunStats.logic";

const lastTurn = {
  inputTokens: 50_000,
  outputTokens: 1_000,
  cacheReadTokens: 45_000,
  cacheWriteTokens: 4_000,
  cacheHitPercent: 90,
  durationMs: 20_000,
  tokensPerSecond: 50,
  model: "claude-opus-5-5",
};

const claudeStats: ComposerRunStatsValue = {
  context: { usedTokens: 84_000, maxTokens: 200_000, usedPercent: 42 },
  lastTurn,
  totals: null,
};

describe("ComposerRunStats", () => {
  it("shows context, cache and speed when the provider reports them", async () => {
    await using screen = await render(
      <ComposerRunStats stats={claudeStats} compact={false} running={false} />,
    );
    const stats = screen.container.querySelector("[data-chat-composer-run-stats]");
    expect(stats?.textContent).toBe("84k / 200k·90% cache·50 tok/s");
    expect(stats?.getAttribute("aria-label")).toBe("Context 42% used, 90% cache, 50 tok/s");
  });

  it("hides cache and speed when the provider lacks their data", async () => {
    await using screen = await render(
      <ComposerRunStats
        stats={{
          ...claudeStats,
          lastTurn: {
            ...lastTurn,
            cacheReadTokens: null,
            cacheHitPercent: null,
            tokensPerSecond: null,
          },
        }}
        compact={false}
        running={false}
      />,
    );
    const stats = screen.container.querySelector("[data-chat-composer-run-stats]");
    expect(stats?.textContent).toBe("84k / 200k");
  });

  it("collapses to the context percent at narrow widths", async () => {
    await using screen = await render(
      <ComposerRunStats stats={claudeStats} compact running={false} />,
    );
    const stats = screen.container.querySelector("[data-chat-composer-run-stats]");
    expect(stats?.textContent).toBe("42%");
  });

  it("renders nothing before any usage arrives", async () => {
    await using screen = await render(
      <ComposerRunStats
        stats={{ context: null, lastTurn: null, totals: null }}
        compact={false}
        running={false}
      />,
    );
    expect(screen.container.querySelector("[data-chat-composer-run-stats]")).toBeNull();
  });
});
