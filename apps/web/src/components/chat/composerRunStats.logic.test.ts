import { ProviderThreadId, type TurnTokenUsage } from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { cacheHitPercent, deriveComposerRunStats, tokensPerSecond } from "./composerRunStats.logic";

const claudeThread = ProviderThreadId.make("provider-thread-claude");
const codexThread = ProviderThreadId.make("provider-thread-codex");

function at(iso: string) {
  return DateTime.makeUnsafe(iso);
}

function turn(input: {
  readonly providerThreadId?: ProviderThreadId;
  readonly startedAt?: string | null;
  readonly completedAt?: string | null;
  readonly usage?: TurnTokenUsage;
  readonly model?: string;
}) {
  return {
    providerThreadId: input.providerThreadId ?? claudeThread,
    startedAt: input.startedAt === null ? null : at(input.startedAt ?? "2026-12-10T10:00:00.000Z"),
    completedAt:
      input.completedAt === null ? null : at(input.completedAt ?? "2026-12-10T10:00:20.000Z"),
    ...(input.usage === undefined ? {} : { turnTokenUsage: input.usage }),
    ...(input.model === undefined ? {} : { model: input.model }),
  };
}

function usage(fields: Partial<Extract<TurnTokenUsage, { usageStatus: "complete" }>>) {
  return {
    usageScope: "main_agent",
    usageStatus: "complete",
    hasSubagents: false,
    inputTokens: 0,
    outputTokens: 0,
    ...fields,
  } satisfies TurnTokenUsage;
}

function contextWindow(usedTokens: number, maxTokens: number | null): ContextWindowSnapshot {
  return { usedTokens, maxTokens } as ContextWindowSnapshot;
}

describe("cacheHitPercent", () => {
  it("divides cache reads by all input tokens", () => {
    expect(cacheHitPercent(45_000, 50_000)).toBe(90);
    expect(cacheHitPercent(0, 12_000)).toBe(0);
  });

  it("is unknown when the provider reports no cache reads or no input", () => {
    expect(cacheHitPercent(undefined, 50_000)).toBeNull();
    expect(cacheHitPercent(100, 0)).toBeNull();
  });
});

describe("tokensPerSecond", () => {
  it("divides output tokens by the seconds elapsed", () => {
    expect(tokensPerSecond(1_000, 20_000)).toBe(50);
    expect(tokensPerSecond(300, 1_500)).toBe(200);
  });

  it("is unknown without output or elapsed time", () => {
    expect(tokensPerSecond(undefined, 20_000)).toBeNull();
    expect(tokensPerSecond(0, 20_000)).toBeNull();
    expect(tokensPerSecond(1_000, null)).toBeNull();
    expect(tokensPerSecond(1_000, 0)).toBeNull();
  });
});

describe("deriveComposerRunStats", () => {
  it("reports context use as a whole percent of the window", () => {
    const stats = deriveComposerRunStats({
      contextWindow: contextWindow(84_000, 200_000),
      providerTurns: [],
      activeProviderThreadId: null,
    });
    expect(stats.context).toEqual({ usedTokens: 84_000, maxTokens: 200_000, usedPercent: 42 });
    expect(stats.lastTurn).toBeNull();
    expect(stats.totals).toBeNull();
  });

  it("leaves the percent unknown without a window", () => {
    const stats = deriveComposerRunStats({
      contextWindow: contextWindow(84_000, null),
      providerTurns: [],
      activeProviderThreadId: null,
    });
    expect(stats.context).toEqual({ usedTokens: 84_000, maxTokens: null, usedPercent: null });
  });

  it("computes cache and speed for the latest finished turn and sums the thread", () => {
    const stats = deriveComposerRunStats({
      contextWindow: null,
      activeProviderThreadId: claudeThread,
      providerTurns: [
        turn({
          completedAt: "2026-12-10T10:00:10.000Z",
          usage: usage({ inputTokens: 10_000, outputTokens: 400, cachedInputTokens: 2_000 }),
        }),
        turn({
          startedAt: "2026-12-10T10:01:00.000Z",
          completedAt: "2026-12-10T10:01:20.000Z",
          model: "claude-opus-5-5",
          usage: usage({
            inputTokens: 50_000,
            outputTokens: 1_000,
            cachedInputTokens: 45_000,
            cacheCreationTokens: 4_000,
          }),
        }),
      ],
    });
    expect(stats.lastTurn).toEqual({
      inputTokens: 50_000,
      outputTokens: 1_000,
      cacheReadTokens: 45_000,
      cacheWriteTokens: 4_000,
      cacheHitPercent: 90,
      durationMs: 20_000,
      tokensPerSecond: 50,
      model: "claude-opus-5-5",
    });
    expect(stats.totals).toEqual({
      turns: 2,
      inputTokens: 60_000,
      outputTokens: 1_400,
      cacheReadTokens: 47_000,
      cacheWriteTokens: 4_000,
    });
  });

  it("hides cache figures for a provider that reports none", () => {
    const stats = deriveComposerRunStats({
      contextWindow: null,
      activeProviderThreadId: null,
      providerTurns: [turn({ usage: usage({ inputTokens: 8_000, outputTokens: 200 }) })],
    });
    expect(stats.lastTurn?.cacheHitPercent).toBeNull();
    expect(stats.lastTurn?.cacheReadTokens).toBeNull();
    expect(stats.totals?.cacheReadTokens).toBeNull();
    expect(stats.lastTurn?.tokensPerSecond).toBe(10);
  });

  it("hides speed when the turn has no start time", () => {
    const stats = deriveComposerRunStats({
      contextWindow: null,
      activeProviderThreadId: null,
      providerTurns: [
        turn({ startedAt: null, usage: usage({ inputTokens: 8_000, outputTokens: 200 }) }),
      ],
    });
    expect(stats.lastTurn?.durationMs).toBeNull();
    expect(stats.lastTurn?.tokensPerSecond).toBeNull();
  });

  it("skips unavailable usage, local commands, and other provider threads for the last turn", () => {
    const stats = deriveComposerRunStats({
      contextWindow: null,
      activeProviderThreadId: claudeThread,
      providerTurns: [
        turn({ usage: usage({ inputTokens: 1_000, outputTokens: 100, cachedInputTokens: 500 }) }),
        turn({
          completedAt: "2026-12-10T10:05:00.000Z",
          usage: { usageScope: "main_agent", usageStatus: "unavailable", hasSubagents: false },
        }),
        turn({
          completedAt: "2026-12-10T10:06:00.000Z",
          usage: usage({ inputTokens: 9, outputTokens: 9, localCommand: true }),
        }),
        turn({
          providerThreadId: codexThread,
          completedAt: "2026-12-10T10:07:00.000Z",
          usage: usage({ inputTokens: 3_000, outputTokens: 300, cachedInputTokens: 0 }),
        }),
      ],
    });
    expect(stats.lastTurn?.inputTokens).toBe(1_000);
    expect(stats.lastTurn?.cacheHitPercent).toBe(50);
    expect(stats.totals).toEqual({
      turns: 2,
      inputTokens: 4_000,
      outputTokens: 400,
      cacheReadTokens: 500,
      cacheWriteTokens: null,
    });
  });
});
