import type { UsageLimitHistorySample } from "@t3tools/contracts";
import { enumerateDays, makeWindow } from "@t3tools/shared/usageFormat";
import { startsNewLimitWindow } from "@t3tools/shared/usageLimits";

export const USAGE_HISTORY_DAYS = 14;

// Spending more than this each day uses up a weekly limit before the week ends.
export const EVEN_DAILY_BURN_PERCENT = 100 / 7;

export interface UsageHistoryDays {
  readonly days: readonly string[];
  readonly timeZone: string;
}

/** The last `USAGE_HISTORY_DAYS` calendar days in the viewer's time zone, ending today. */
export function usageHistoryDays(now: number): UsageHistoryDays {
  const window = makeWindow(USAGE_HISTORY_DAYS, new Date(now));
  return { days: enumerateDays(window.sinceDay, window.untilDay), timeZone: window.timeZone };
}

/**
 * Percent of the weekly limit used on each day, summed from the rise between readings and
 * counted on the day of the later reading. A new window counts its whole percent. Days before
 * the first reading are `null`, as nothing says what was used on them.
 */
export function dailyLimitBurn(
  samples: ReadonlyArray<UsageLimitHistorySample>,
  { days, timeZone }: UsageHistoryDays,
): ReadonlyArray<number | null> {
  const dayOf = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const burn = new Map<string, number>();
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1]!;
    const next = samples[index]!;
    const used = startsNewLimitWindow(previous, next)
      ? next.usedPercent
      : Math.max(0, next.usedPercent - previous.usedPercent);
    const day = dayOf.format(next.at);
    burn.set(day, (burn.get(day) ?? 0) + used);
  }
  const first = samples[0];
  const firstDay = first === undefined ? null : dayOf.format(first.at);
  return days.map((day) => (firstDay === null || day < firstDay ? null : (burn.get(day) ?? 0)));
}

export function isHighBurn(percent: number | null): boolean {
  return percent !== null && percent > EVEN_DAILY_BURN_PERCENT;
}
