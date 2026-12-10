import type { OrchestrationV2ProviderTurn, ProviderThreadId } from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import * as DateTime from "effect/DateTime";

type StatsTurn = Pick<
  OrchestrationV2ProviderTurn,
  "providerThreadId" | "startedAt" | "completedAt" | "turnTokenUsage" | "model"
>;

export interface ComposerContextStats {
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  /** Whole percent of the window in use, 0 to 100. Null without a known window. */
  readonly usedPercent: number | null;
}

export interface ComposerTurnStats {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
  readonly cacheHitPercent: number | null;
  readonly durationMs: number | null;
  readonly tokensPerSecond: number | null;
  readonly model: string | null;
}

export interface ComposerThreadTotals {
  readonly turns: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number | null;
  readonly cacheWriteTokens: number | null;
}

export interface ComposerRunStats {
  readonly context: ComposerContextStats | null;
  readonly lastTurn: ComposerTurnStats | null;
  readonly totals: ComposerThreadTotals | null;
}

/** Cache reads as a share of all input tokens; providers report input including cache reads and writes. */
export function cacheHitPercent(
  cacheReadTokens: number | undefined,
  inputTokens: number | undefined,
): number | null {
  if (cacheReadTokens === undefined || inputTokens === undefined || inputTokens <= 0) return null;
  return Math.min(100, (cacheReadTokens / inputTokens) * 100);
}

export function tokensPerSecond(
  outputTokens: number | undefined,
  durationMs: number | null,
): number | null {
  if (outputTokens === undefined || outputTokens <= 0 || durationMs === null || durationMs <= 0) {
    return null;
  }
  return outputTokens / (durationMs / 1000);
}

function contextStats(snapshot: ContextWindowSnapshot | null): ComposerContextStats | null {
  if (snapshot === null) return null;
  const maxTokens =
    snapshot.maxTokens != null && snapshot.maxTokens > 0 ? snapshot.maxTokens : null;
  return {
    usedTokens: snapshot.usedTokens,
    maxTokens,
    usedPercent:
      maxTokens === null
        ? null
        : Math.round(Math.max(0, Math.min(100, (snapshot.usedTokens / maxTokens) * 100))),
  };
}

// A local command's counters describe its output, not model work.
function countedUsage(turn: StatsTurn) {
  const usage = turn.turnTokenUsage;
  if (usage === undefined || usage.usageStatus === "unavailable" || usage.localCommand === true) {
    return null;
  }
  return usage;
}

function turnStats(turn: StatsTurn): ComposerTurnStats | null {
  const usage = countedUsage(turn);
  if (usage === null) return null;
  const durationMs =
    turn.startedAt !== null && turn.completedAt !== null
      ? DateTime.toEpochMillis(turn.completedAt) - DateTime.toEpochMillis(turn.startedAt)
      : null;
  return {
    inputTokens: usage.inputTokens ?? null,
    outputTokens: usage.outputTokens ?? null,
    cacheReadTokens: usage.cachedInputTokens ?? null,
    cacheWriteTokens: usage.cacheCreationTokens ?? null,
    cacheHitPercent: cacheHitPercent(usage.cachedInputTokens, usage.inputTokens),
    durationMs: durationMs !== null && durationMs > 0 ? durationMs : null,
    tokensPerSecond: tokensPerSecond(usage.outputTokens, durationMs),
    model: turn.model ?? usage.models?.at(-1) ?? null,
  };
}

function addOptional(total: number | null, value: number | undefined): number | null {
  return value === undefined ? total : (total ?? 0) + value;
}

/**
 * Stats for the composer footer. Turn usage arrives when a turn ends, so the turn figures describe
 * the latest finished turn of the active provider thread; context updates while a turn streams.
 */
export function deriveComposerRunStats(input: {
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly providerTurns: ReadonlyArray<StatsTurn>;
  readonly activeProviderThreadId: ProviderThreadId | null;
}): ComposerRunStats {
  let latest: StatsTurn | null = null;
  let turns = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens: number | null = null;
  let cacheWriteTokens: number | null = null;
  for (const turn of input.providerTurns) {
    const usage = countedUsage(turn);
    if (usage === null) continue;
    turns += 1;
    inputTokens += usage.inputTokens ?? 0;
    outputTokens += usage.outputTokens ?? 0;
    cacheReadTokens = addOptional(cacheReadTokens, usage.cachedInputTokens);
    cacheWriteTokens = addOptional(cacheWriteTokens, usage.cacheCreationTokens);
    if (
      turn.completedAt !== null &&
      (input.activeProviderThreadId === null ||
        turn.providerThreadId === input.activeProviderThreadId) &&
      (latest?.completedAt == null ||
        DateTime.toEpochMillis(turn.completedAt) >= DateTime.toEpochMillis(latest.completedAt))
    ) {
      latest = turn;
    }
  }
  return {
    context: contextStats(input.contextWindow),
    lastTurn: latest === null ? null : turnStats(latest),
    totals:
      turns === 0 ? null : { turns, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens },
  };
}
