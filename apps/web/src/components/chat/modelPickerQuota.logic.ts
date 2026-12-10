import type { ServerProvider } from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";

import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";

/** Below this the account is about to stop working mid-thread. */
const LOW_QUOTA_REMAINING_PERCENT = 15;
/** An alternative must have at least this much left so switching is worth it. */
const ROOMY_QUOTA_REMAINING_PERCENT = 30;

export interface QuotaWindowLeft {
  readonly label: string;
  readonly remainingPercent: number;
}

export interface QuotaSwitchSuggestion {
  readonly low: QuotaWindowLeft;
  readonly alternative: ProviderInstanceEntry;
  readonly alternativeRemainingPercent: number;
}

/** The account-wide window with the least left; model-scoped and already reset windows don't stop a new thread. */
export function lowestQuotaWindow(provider: ServerProvider, now: number): QuotaWindowLeft | null {
  const limits = provider.usageLimits;
  if (!limits || limits.unavailable) return null;
  let lowest: QuotaWindowLeft | null = null;
  for (const window of limits.windows) {
    if (window.modelIds !== undefined || window.providerIds !== undefined) continue;
    if (window.resetsAt !== undefined && Date.parse(window.resetsAt) <= now) continue;
    const left = remainingPercent(window);
    if (lowest === null || left < lowest.remainingPercent) {
      lowest = { label: window.label, remainingPercent: left };
    }
  }
  return lowest;
}

export function quotaSwitchSuggestion(
  selected: ProviderInstanceEntry,
  entries: ReadonlyArray<ProviderInstanceEntry>,
  now: number,
): QuotaSwitchSuggestion | null {
  const low = lowestQuotaWindow(selected.snapshot, now);
  if (!low || low.remainingPercent >= LOW_QUOTA_REMAINING_PERCENT) return null;
  let best: QuotaSwitchSuggestion | null = null;
  for (const entry of entries) {
    if (
      entry.instanceId === selected.instanceId ||
      entry.driverKind !== selected.driverKind ||
      !isProviderInstancePickerReady(entry)
    ) {
      continue;
    }
    const left = lowestQuotaWindow(entry.snapshot, now)?.remainingPercent;
    if (left === undefined || left < ROOMY_QUOTA_REMAINING_PERCENT) continue;
    if (best === null || left > best.alternativeRemainingPercent) {
      best = { low, alternative: entry, alternativeRemainingPercent: left };
    }
  }
  return best;
}
