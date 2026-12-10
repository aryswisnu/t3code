import type { EnvironmentId, ServerProvider, UsageLimitHistory } from "@t3tools/contracts";
import { formatDayShort } from "@t3tools/shared/usageFormat";
import { accountWeeklyWindow, type LimitPresentations } from "@t3tools/shared/usageLimits";
import { Atom } from "effect/reactivity";
import { T, useGT, useLocale } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  EVEN_DAILY_BURN_PERCENT,
  dailyLimitBurn,
  isHighBurn,
  type UsageHistoryDays,
  usageHistoryDays,
} from "./usageLimitHistory.logic";

const usageLimitHistoryAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    serverEnvironment.usageLimitHistory.run(get.registry, { environmentId, input: {} }),
  ).pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`usage-limit-history:${environmentId}`)),
);

/** Reads the history again after a limits refresh, which can add a reading on the server. */
export function rereadUsageLimitHistory(environmentIds: Iterable<EnvironmentId>) {
  for (const environmentId of environmentIds) {
    appAtomRegistry.refresh(usageLimitHistoryAtom(environmentId));
  }
}

const NO_SAMPLES: UsageLimitHistory["accounts"][number]["samples"] = [];

function providerName(provider: ServerProvider): string {
  return provider.displayName ?? providerClients.get(provider.driver)?.label ?? provider.driver;
}

/** Each account's weekly limit used per day, from the readings the server keeps. */
export function UsageLimitHistorySection({
  presentations,
  now,
}: {
  readonly presentations: LimitPresentations;
  readonly now: number;
}) {
  const environments = [...presentations].flatMap(([environmentId, presentation]) => {
    const providers = (presentation.serverConfig?.providers ?? []).filter(
      (provider) =>
        provider.enabled && accountWeeklyWindow(provider.usageLimits?.windows ?? []) !== undefined,
    );
    return providers.length === 0 ? [] : [{ environmentId, providers }];
  });
  if (environments.length === 0) return null;
  const historyDays = usageHistoryDays(now);
  return (
    <UsageLimitHistoryFrame days={historyDays.days}>
      {environments.map(({ environmentId, providers }) => (
        <EnvironmentHistoryRows
          key={environmentId}
          environmentId={environmentId}
          providers={providers}
          historyDays={historyDays}
        />
      ))}
    </UsageLimitHistoryFrame>
  );
}

function EnvironmentHistoryRows({
  environmentId,
  providers,
  historyDays,
}: {
  readonly environmentId: EnvironmentId;
  readonly providers: readonly ServerProvider[];
  readonly historyDays: UsageHistoryDays;
}) {
  const query = useEnvironmentQuery(usageLimitHistoryAtom(environmentId));
  const samples = new Map(
    (query.data?.accounts ?? []).map((account) => [account.instanceId, account.samples]),
  );
  return providers.map((provider) => (
    <UsageLimitHistoryRow
      key={provider.instanceId}
      name={providerName(provider)}
      driver={provider.driver}
      burn={dailyLimitBurn(samples.get(provider.instanceId) ?? NO_SAMPLES, historyDays)}
      resetsAt={accountWeeklyWindow(provider.usageLimits?.windows ?? [])?.resetsAt}
      days={historyDays.days}
    />
  ));
}

export function UsageLimitHistoryFrame({
  days,
  children,
}: {
  readonly days: readonly string[];
  readonly children: ReactNode;
}) {
  const locale = useLocale();
  const first = days[0];
  return (
    <section data-testid="usage-limit-history" className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-sm font-medium text-foreground">
          <T>Weekly limit used per day</T>
        </h2>
        <p className="text-xs text-muted-foreground">
          <T>The line marks an even pace, which spends the weekly limit over exactly seven days.</T>
        </p>
      </div>
      <div className="flex flex-col gap-4 rounded-lg border border-border/60 p-4">
        <ul className="flex flex-col gap-4">{children}</ul>
        <div aria-hidden className="flex items-center gap-4 text-2xs text-muted-foreground">
          <span className="hidden w-40 shrink-0 sm:block" />
          <span className="flex flex-1 justify-between tabular-nums">
            <span>{first ? formatDayShort(first, locale) : null}</span>
            <T>Today</T>
          </span>
          <span className="w-24 shrink-0" />
        </div>
      </div>
    </section>
  );
}

export function UsageLimitHistoryRow({
  name,
  driver,
  burn,
  resetsAt,
  days,
}: {
  readonly name: string;
  readonly driver: ServerProvider["driver"];
  readonly burn: ReadonlyArray<number | null>;
  readonly resetsAt: string | undefined;
  readonly days: readonly string[];
}) {
  const gt = useGT();
  const locale = useLocale();
  const scale = Math.max(2 * EVEN_DAILY_BURN_PERCENT, ...burn.map((day) => day ?? 0));
  const today = burn.at(-1) ?? null;
  // A weekly window resets within the next seven days, so its weekday names one day.
  const resets = resetsAt
    ? new Intl.DateTimeFormat(locale, { weekday: "short" }).format(Date.parse(resetsAt))
    : null;
  return (
    <li
      data-usage-history-account={name}
      className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4"
    >
      <span className="flex w-40 min-w-0 shrink-0 items-center gap-1.5 text-sm">
        <ProviderInstanceIcon
          driverKind={driver}
          displayName={name}
          className="size-4"
          iconClassName="size-3.5 text-foreground/80"
        />
        <span className="truncate font-medium text-foreground">{name}</span>
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-4">
        <span className="relative flex h-10 flex-1 items-end gap-0.5 border-b border-border">
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-0 border-t border-dashed border-muted-foreground/40"
            style={{ bottom: `${(EVEN_DAILY_BURN_PERCENT / scale) * 100}%` }}
          />
          {burn.map((used, index) => {
            const day = days[index] ?? "";
            const label =
              used === null
                ? gt`${{ day: formatDayShort(day, locale) }}: no readings`
                : gt`${{ day: formatDayShort(day, locale) }}: ${{ used: Math.round(used) }}% of the weekly limit`;
            return (
              <SharedTooltipTrigger
                key={day}
                label={label}
                render={
                  <span
                    role="img"
                    aria-label={label}
                    className="flex h-full min-w-0 flex-1 items-end"
                  />
                }
              >
                {used === null ? null : (
                  <span
                    className={cn(
                      "w-full rounded-t-sm",
                      isHighBurn(used) ? "bg-warning" : "bg-muted-foreground/45",
                    )}
                    style={{ height: used > 0 ? `max(${(used / scale) * 100}%, 2px)` : "1px" }}
                  />
                )}
              </SharedTooltipTrigger>
            );
          })}
        </span>
        <span className="flex w-24 shrink-0 flex-col items-end gap-0.5 text-end">
          <span
            className={cn(
              "text-sm font-semibold tabular-nums",
              isHighBurn(today) ? "text-warning-foreground" : "text-foreground",
            )}
          >
            {today === null ? "–" : gt`${{ used: Math.round(today) }}% today`}
          </span>
          {resets ? (
            <span className="text-2xs whitespace-nowrap text-muted-foreground">
              {gt`Resets ${{ resetsAt: resets }}`}
            </span>
          ) : null}
        </span>
      </span>
    </li>
  );
}
