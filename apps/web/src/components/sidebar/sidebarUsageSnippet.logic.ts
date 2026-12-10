import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  type LimitAccount,
  type LimitPoolMember,
  type LimitPresentations,
  remainingPercent,
} from "@t3tools/shared/usageLimits";

const SIDEBAR_USAGE_WINDOWS_PER_ACCOUNT = 2;
const SIDEBAR_USAGE_LOW_REMAINING_PERCENT = 20;

export interface SidebarUsageWindow {
  readonly key: string;
  readonly label: string;
  readonly remainingPercent: number;
  readonly window: LimitPoolMember["window"];
}

export interface SidebarUsageAccount {
  readonly account: LimitAccount;
  readonly windows: readonly SidebarUsageWindow[];
}

/**
 * The Limits tab's pools turned around to one row per account, keeping its window order and
 * per-member windows so each percent matches the tab's own "% left".
 */
export function sidebarUsageAccounts(
  presentations: LimitPresentations,
  now: number,
): readonly SidebarUsageAccount[] {
  return collectLimitPools(collectLimitAccounts(presentations), now).flatMap((pool) => {
    const windows = displayLimitWindows(pool);
    return pool.accounts.flatMap((account) => {
      const shown = windows.flatMap((pool) =>
        pool.members
          .filter((member) => member.account.key === account.key)
          .map((member) => ({
            key: `${pool.kind}:${pool.id}`,
            label: pool.label,
            remainingPercent: remainingPercent(member.window),
            window: member.window,
          })),
      );
      return shown.length === 0
        ? []
        : [{ account, windows: shown.slice(0, SIDEBAR_USAGE_WINDOWS_PER_ACCOUNT) }];
    });
  });
}

/** The account's emptiest shown window once it drops below the low mark, so its reset earns a spot on the row. */
export function lowSidebarUsageWindow(
  windows: readonly SidebarUsageWindow[],
): SidebarUsageWindow | null {
  const lowest = windows.reduce<SidebarUsageWindow | null>(
    (low, window) =>
      low === null || window.remainingPercent < low.remainingPercent ? window : low,
    null,
  );
  return lowest !== null && lowest.remainingPercent < SIDEBAR_USAGE_LOW_REMAINING_PERCENT
    ? lowest
    : null;
}
