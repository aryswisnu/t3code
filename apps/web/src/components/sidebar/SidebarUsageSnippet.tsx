import { useAtomValue } from "@effect/atom-react";
import { environmentIdsKey, refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import { type LimitPresentations, paceRemainingPercent } from "@t3tools/shared/usageLimits";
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
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import { barColor, shownLimitPresentations } from "../usage/UsageLimits";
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
  const labels = accounts[0]!.windows.map((window) => window.label);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group/usage @container w-full rounded-lg border border-sidebar-border/60 bg-sidebar-control-surface px-2 py-1.5 text-start outline-none transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none"
    >
      {/* Narrow sidebars put the name above the bars so neither gets squeezed. */}
      <span className="grid grid-cols-2 gap-x-3 @min-[22rem]:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)]">
        <span
          aria-hidden
          className="col-span-full grid grid-cols-subgrid pb-1 text-4xs font-medium uppercase leading-none tracking-wider text-sidebar-muted-foreground/70"
        >
          <span className="hidden @min-[22rem]:block" />
          {labels.map((label) => (
            <span key={label} className="ps-0.5">
              {label}
            </span>
          ))}
        </span>
        {accounts.map((row) => (
          <AccountUsage key={row.account.key} row={row} now={now} />
        ))}
      </span>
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
  const m = useMessages();
  const name = accountLabel(row.account);
  const accent =
    normalizeProviderAccentColor(row.account.accentColor) ?? barColor(row.account.driver);
  const first = row.windows[0];
  const refill = first ? formatResetsIn(first.window, now, m, "refill") : null;
  return (
    <span
      className="col-span-full grid grid-cols-subgrid items-center gap-y-1 py-0.75"
      data-usage-account={row.account.key}
    >
      <SharedTooltipTrigger
        label={refill ? `${name} · ${refill}` : name}
        side="top"
        render={
          <span className="col-span-full flex items-center gap-1.5 text-2xs leading-none @min-[22rem]:col-span-1" />
        }
      >
        <ProviderInstanceIcon
          driverKind={row.account.driver}
          displayName={name}
          accentColor={row.account.accentColor}
          showBadge={Boolean(row.account.displayName)}
          badgeContent="none"
          indicatorBackground="var(--sidebar-control-surface)"
          className="size-4"
          iconClassName="size-3.5 text-sidebar-foreground/85"
        />
        <span
          data-usage-account-name
          className="whitespace-nowrap font-medium text-sidebar-foreground"
        >
          {name}
        </span>
      </SharedTooltipTrigger>
      {row.windows.map((window) => (
        <WindowUsage key={window.key} name={name} window={window} accent={accent} now={now} />
      ))}
    </span>
  );
}

function WindowUsage({
  name,
  window,
  accent,
  now,
}: {
  readonly name: string;
  readonly window: SidebarUsageWindow;
  readonly accent: string;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const remaining = window.remainingPercent;
  const tone = limitTone(remaining);
  const timeLeft = paceRemainingPercent(window.window, now);
  const resetsAt = window.window.resetsAt
    ? formatUpcomingTimestamp(window.window.resetsAt, timestampFormat, now, undefined, m)
    : null;
  const tooltip = [
    gt`${{ name }} · ${{ label: window.label }}: ${{ remaining }}% left`,
    resetsAt ? gt`Resets ${{ resetsAt }}` : null,
    formatResetsIn(window.window, now, m, "in"),
    timeLeft === null ? null : `${gt`Even pace`}: ${gt`${{ timeLeft }}% left by now`}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <SharedTooltipTrigger
      label={tooltip}
      side="top"
      render={<span className="flex min-w-0 items-center gap-1.5 text-2xs leading-none" />}
    >
      <span className="relative h-1 min-w-6 flex-1 rounded-full bg-muted-foreground/20 dark:bg-muted-foreground/15">
        {remaining > 0 ? (
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-full transition-[width] duration-500 ease-out motion-reduce:transition-none",
              tone === "error" ? "bg-error" : tone === "warning" ? "bg-warning" : null,
            )}
            style={{
              width: `max(${remaining}%, 4px)`,
              ...(tone === null ? { backgroundColor: accent } : {}),
            }}
          />
        ) : null}
        {/* Fill short of the tick means the quota is draining faster than the window elapses. */}
        {timeLeft !== null ? (
          <span
            aria-hidden
            className="absolute -inset-y-0.5 w-px -translate-x-1/2 bg-sidebar-foreground/70"
            style={{ left: `clamp(0.5px, ${timeLeft}%, calc(100% - 0.5px))` }}
          />
        ) : null}
      </span>
      <span
        className={cn(
          "w-[4ch] shrink-0 text-end font-semibold tabular-nums",
          tone === "error"
            ? "text-error-foreground"
            : tone === "warning"
              ? "text-warning-foreground"
              : "text-sidebar-foreground",
        )}
      >
        {remaining}
        <span className="text-4xs font-medium opacity-60">%</span>
      </span>
    </SharedTooltipTrigger>
  );
}
