import { useAtomValue } from "@effect/atom-react";
import { environmentIdsKey, refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { limitTone } from "../chat/ThreadDetailsUsage";
import { providerClients } from "../settings/providerDriverMeta";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import { shownLimitPresentations } from "../usage/UsageLimits";
import { readUsagePagePreferences } from "../usage/usagePagePreferences";
import {
  sidebarUsageAccounts,
  type SidebarUsageAccount,
  type SidebarUsageWindow,
} from "./sidebarUsageSnippet.logic";

// Matches the automatic refresh throttle in refreshUsageLimits, so each tick can reach providers.
const LIMITS_REFRESH_MS = 5 * 60_000;

export function SidebarUsageSnippet() {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const nowMinute = useNowMinute();
  useAutomaticLimitsRefresh();
  const hiddenProviders = new Set(readUsagePagePreferences().hiddenProviders);
  return (
    <SidebarUsageSnippetView
      presentations={shownLimitPresentations(presentations, null, hiddenProviders)}
      now={Date.parse(`${nowMinute}:00Z`)}
      onOpen={() => {
        if (isMobile) setOpenMobile(false);
        void navigate({ to: "/usage" });
      }}
    />
  );
}

function useAutomaticLimitsRefresh() {
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const connected = [...presentations]
    .filter(
      ([, presentation]) =>
        presentation.connection.phase === "connected" && presentation.serverConfig !== null,
    )
    .map(([environmentId]) => environmentId);
  const connectedKey = environmentIdsKey(connected);
  const refresh = useEffectEvent(() => {
    for (const environmentId of connected) {
      void refreshUsageLimits(
        environmentId,
        () => refreshProviders({ environmentId, input: { limitsOnly: true, fresh: false } }),
        true,
      );
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- server limits only refresh on request, so the always-visible snippet asks on a throttled timer
  useEffect(() => {
    if (!connectedKey) return;
    refresh();
    const timer = setInterval(refresh, LIMITS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [connectedKey]);
}

export function SidebarUsageSnippetView({
  presentations,
  now,
  onOpen,
}: {
  readonly presentations: LimitPresentations;
  readonly now: number;
  readonly onOpen: () => void;
}) {
  const accounts = sidebarUsageAccounts(presentations, now);
  if (accounts.length === 0) return null;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full flex-col gap-1.5 rounded-lg px-2 py-1.5 text-start outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {accounts.map((row) => (
        <AccountUsage key={row.account.key} row={row} now={now} />
      ))}
    </button>
  );
}

function accountLabel(account: SidebarUsageAccount["account"]): string {
  return (
    account.displayName ??
    account.email ??
    providerClients.get(account.driver)?.label ??
    String(account.driver)
  );
}

function AccountUsage({ row, now }: { readonly row: SidebarUsageAccount; readonly now: number }) {
  const name = accountLabel(row.account);
  return (
    <span className="flex min-w-0 flex-col gap-0.5" data-usage-account={row.account.key}>
      <span className="truncate text-2xs font-medium text-sidebar-foreground">{name}</span>
      <span className="grid grid-cols-2 gap-x-3">
        {row.windows.map((window) => (
          <WindowUsage key={window.key} name={name} window={window} now={now} />
        ))}
      </span>
    </span>
  );
}

function WindowUsage({
  name,
  window,
  now,
}: {
  readonly name: string;
  readonly window: SidebarUsageWindow;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const remaining = window.remainingPercent;
  const tone = limitTone(remaining);
  const resetsAt = window.window.resetsAt
    ? formatUpcomingTimestamp(window.window.resetsAt, timestampFormat, now, undefined, m)
    : null;
  const tooltip = [
    gt`${{ name }} · ${{ label: window.label }}: ${{ remaining }}% left`,
    resetsAt ? gt`Resets ${{ resetsAt }}` : null,
    formatResetsIn(window.window, now, m, "in"),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <SharedTooltipTrigger
      label={tooltip}
      side="top"
      render={
        <span className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1.5 text-2xs" />
      }
    >
      <span className="truncate text-muted-foreground">{window.label}</span>
      <span
        className={cn(
          "font-medium tabular-nums",
          tone === "error"
            ? "text-error-foreground"
            : tone === "warning"
              ? "text-warning-foreground"
              : "text-foreground/80",
        )}
      >
        {remaining}%
      </span>
      <span className="relative col-span-2 h-[3px] rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20">
        {remaining > 0 ? (
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-full",
              tone === "error"
                ? "bg-error"
                : tone === "warning"
                  ? "bg-warning"
                  : "bg-foreground/80",
            )}
            style={{ width: `${remaining}%` }}
          />
        ) : null}
      </span>
    </SharedTooltipTrigger>
  );
}
