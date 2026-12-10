import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { Minimize2Icon } from "lucide-react";
import type { ReactNode } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type {
  ComposerRunStats as ComposerRunStatsValue,
  ComposerThreadTotals,
  ComposerTurnStats,
} from "./composerRunStats.logic";

const RING_RADIUS = 5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function ContextRing({ percent }: { readonly percent: number | null }) {
  const tone = percent === null ? null : percent >= 90 ? "error" : percent >= 80 ? "warning" : null;
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className="shrink-0">
      <circle
        cx="7"
        cy="7"
        r={RING_RADIUS}
        fill="none"
        strokeWidth="2"
        className="stroke-muted-foreground/25"
      />
      {percent !== null && percent > 0 ? (
        <circle
          cx="7"
          cy="7"
          r={RING_RADIUS}
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={`${(percent / 100) * RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`}
          transform="rotate(-90 7 7)"
          className={cn(
            tone === "error"
              ? "stroke-error"
              : tone === "warning"
                ? "stroke-warning"
                : "stroke-muted-foreground",
          )}
        />
      ) : null}
    </svg>
  );
}

function DetailRow({ label, value }: { readonly label: string; readonly value: ReactNode }) {
  return (
    <>
      <span className="text-muted-foreground">{label}</span>
      <span className="text-end tabular-nums">{value}</span>
    </>
  );
}

/** Context, cache and speed for the thread, quiet beside the attach button. Compact shows the ring alone. */
export function ComposerRunStats({
  stats,
  compact,
  running,
}: {
  readonly stats: ComposerRunStatsValue;
  readonly compact: boolean;
  readonly running: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const formattingLocale = useFormattingLocale();
  const { context, lastTurn, totals } = stats;
  if (context === null && lastTurn === null) return null;

  const count = (value: number) => value.toLocaleString(locale);
  const percent = (value: number) => Math.round(value);
  const rate = (value: number) => Math.round(value).toLocaleString(locale);
  const usedPercent = context?.usedPercent ?? null;
  const contextLabel =
    context === null
      ? null
      : context.maxTokens !== null
        ? `${formatContextWindowTokens(context.usedTokens, formattingLocale)} / ${formatContextWindowTokens(context.maxTokens, formattingLocale)}`
        : formatContextWindowTokens(context.usedTokens, formattingLocale);
  const cacheLabel =
    lastTurn?.cacheHitPercent != null
      ? gt`${{ percent: percent(lastTurn.cacheHitPercent) }}% cache`
      : null;
  const speedLabel =
    lastTurn?.tokensPerSecond != null
      ? gt`${{ rate: rate(lastTurn.tokensPerSecond) }} tok/s`
      : null;
  const summary = [
    contextLabel === null
      ? null
      : usedPercent !== null
        ? gt`Context ${{ percent: usedPercent }}% used`
        : gt`Context ${{ tokens: contextLabel }} tokens`,
    cacheLabel,
    speedLabel,
  ].filter((part) => part !== null);

  const usageRows = (usage: ComposerTurnStats | ComposerThreadTotals) => (
    <>
      {usage.inputTokens !== null ? (
        <DetailRow
          label={gt({ context: "tokens sent to the model" })`Input`}
          value={count(usage.inputTokens)}
        />
      ) : null}
      {usage.outputTokens !== null ? (
        <DetailRow
          label={gt({ context: "tokens the model wrote" })`Output`}
          value={count(usage.outputTokens)}
        />
      ) : null}
      {usage.cacheReadTokens !== null ? (
        <DetailRow label={gt`Cache read`} value={count(usage.cacheReadTokens)} />
      ) : null}
      {usage.cacheWriteTokens !== null ? (
        <DetailRow label={gt`Cache write`} value={count(usage.cacheWriteTokens)} />
      ) : null}
    </>
  );

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            tabIndex={0}
            data-chat-composer-run-stats="true"
            aria-label={summary.join(", ")}
            className="flex h-7 min-w-0 shrink-0 cursor-default items-center gap-1.5 rounded-md px-1.5 text-xs whitespace-nowrap text-muted-foreground tabular-nums outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
      >
        {context !== null ? <ContextRing percent={usedPercent} /> : null}
        {compact ? (
          usedPercent !== null ? (
            <span>{usedPercent}%</span>
          ) : null
        ) : (
          <>
            {contextLabel !== null ? <span>{contextLabel}</span> : null}
            {cacheLabel !== null ? <span aria-hidden>·</span> : null}
            {cacheLabel !== null ? <span>{cacheLabel}</span> : null}
            {speedLabel !== null ? <span aria-hidden>·</span> : null}
            {speedLabel !== null ? <span>{speedLabel}</span> : null}
          </>
        )}
      </TooltipTrigger>
      <TooltipPopup side="top">
        <div className="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 text-xs">
          {context !== null ? (
            <>
              <span className="col-span-2 font-medium text-foreground">
                {gt({ context: "the model's context window" })`Context`}
              </span>
              <DetailRow
                label={gt`Used`}
                value={
                  context.maxTokens !== null && usedPercent !== null
                    ? gt`${{ used: count(context.usedTokens) }} of ${{ max: count(context.maxTokens) }} (${{ percent: usedPercent }}%)`
                    : count(context.usedTokens)
                }
              />
            </>
          ) : null}
          {lastTurn !== null ? (
            <>
              <span className="col-span-2 mt-1 font-medium text-foreground">{gt`Last turn`}</span>
              {usageRows(lastTurn)}
              {lastTurn.cacheHitPercent !== null ? (
                <DetailRow label={gt`Cache hit`} value={`${percent(lastTurn.cacheHitPercent)}%`} />
              ) : null}
              {lastTurn.durationMs !== null ? (
                <DetailRow label={gt`Turn time`} value={formatDuration(lastTurn.durationMs, m)} />
              ) : null}
              {lastTurn.tokensPerSecond !== null ? (
                <DetailRow
                  label={gt`Speed`}
                  value={gt`${{ rate: rate(lastTurn.tokensPerSecond) }} tok/s`}
                />
              ) : null}
              {lastTurn.model !== null ? (
                <DetailRow label={gt({ context: "AI model" })`Model`} value={lastTurn.model} />
              ) : null}
            </>
          ) : null}
          {totals !== null && totals.turns > 1 ? (
            <>
              <span className="col-span-2 mt-1 font-medium text-foreground">
                {gt`Thread total`}
              </span>
              {usageRows(totals)}
            </>
          ) : null}
          {lastTurn?.tokensPerSecond != null ? (
            <span className="col-span-2 mt-1 max-w-64 text-muted-foreground">
              {gt`Speed is output tokens over the whole turn, including tool calls.`}
            </span>
          ) : null}
          {running && lastTurn !== null ? (
            <span className="col-span-2 max-w-64 text-muted-foreground">
              {gt`Turn figures update when this turn ends.`}
            </span>
          ) : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}

/** Runs the provider's own /compact, the same path as the slash command and its shortcut. */
export function ComposerCompactButton({
  disabled,
  onCompact,
}: {
  readonly disabled: boolean;
  readonly onCompact: () => void;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-chat-composer-compact-context="true"
          disabled={disabled}
          onPointerDown={(event) => event.preventDefault()}
          onClick={onCompact}
          aria-label={gt`Compact context`}
        />
      }
      label={
        <>
          <T>Compact context</T>
        </>
      }
    >
      <Minimize2Icon aria-hidden="true" />
    </SharedTooltipTrigger>
  );
}
