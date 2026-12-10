import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import * as Schema from "effect/Schema";
import { n, part, plural, useGT } from "gt-react";
import { BotIcon, ChevronDownIcon, CircleDashedIcon } from "lucide-react";
import { type ComponentProps, memo, type ReactNode, useId, useState } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { useDelegatedUnderParent, useThreadShell } from "../../state/entities";
import { SidebarThreadRow, type SortableThreadRow } from "./SidebarThreadRow";
import {
  subagentAncestorKeys,
  subagentChildrenByParent,
  visibleSubthreads,
} from "./subthreads.logic";

const EXPANDED_SUBTHREADS_KEY = "t3code:sidebar:expanded-subthreads";
const ExpandedSubthreadKeys = Schema.Array(Schema.String);
const MAX_EXPANDED_SUBTHREADS = 200;
const NO_EXPANDED_SUBTHREADS: ReadonlyArray<string> = [];
/** Deeper subagents stop indenting, so the row keeps room for its title. */
const MAX_SUBTHREAD_INDENT = 3;

const threadShellKey = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/**
 * The sidebar's subagent nesting. Which parents are open is saved per parent. Opening a subagent
 * opens its ancestors for this view only, and the open subagent's row, not its listed ancestor's,
 * is the active row.
 */
export function useSidebarSubthreads(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly routeThreadKey: string | null;
  /** The listed row that stands in for the route thread. */
  readonly routeRowThreadKey: string | null;
}) {
  const { threads, routeThreadKey, routeRowThreadKey } = input;
  const delegatedUnderParent = useDelegatedUnderParent();
  const [stored, setStored] = useLocalStorage(
    EXPANDED_SUBTHREADS_KEY,
    NO_EXPANDED_SUBTHREADS,
    ExpandedSubthreadKeys,
  );
  const [reveal, setReveal] = useState<{
    readonly route: string | null;
    readonly keys: readonly string[];
  }>({ route: null, keys: [] });
  // The route can arrive before its thread loads, so the reveal waits for the thread.
  if (
    reveal.route !== routeThreadKey &&
    (routeThreadKey === null || threads.some((thread) => threadShellKey(thread) === routeThreadKey))
  ) {
    setReveal({
      route: routeThreadKey,
      keys:
        routeThreadKey === null
          ? []
          : subagentAncestorKeys(routeThreadKey, threads, delegatedUnderParent),
    });
  }
  const isExpanded = (key: string) => stored.includes(key) || reveal.keys.includes(key);
  const toggle = (key: string) => {
    if (isExpanded(key)) {
      setStored((keys) => keys.filter((candidate) => candidate !== key));
      setReveal((current) => ({
        ...current,
        keys: current.keys.filter((candidate) => candidate !== key),
      }));
    } else {
      setStored((keys) => [...keys, key].slice(-MAX_EXPANDED_SUBTHREADS));
    }
  };
  const childrenByParent = subagentChildrenByParent(threads, delegatedUnderParent);
  const visibleKeysUnder = (key: string) =>
    visibleSubthreads(key, childrenByParent, isExpanded).map((row) => row.key);
  const routeRowShown =
    routeThreadKey !== null &&
    routeRowThreadKey !== null &&
    routeRowThreadKey !== routeThreadKey &&
    visibleKeysUnder(routeRowThreadKey).includes(routeThreadKey);
  return {
    childrenByParent,
    isExpanded,
    toggle,
    /** Listed row keys with each open parent's subagent rows after it. */
    withSubthreadKeys: (keys: readonly string[]) =>
      keys.flatMap((key) => [key, ...visibleKeysUnder(key)]),
    /** The subagent shells by key, for rows the list does not index. */
    subthreadByKey: new Map(
      [...childrenByParent.values()].flat().map((thread) => [threadShellKey(thread), thread]),
    ),
    activeRowKey: routeRowShown ? routeThreadKey : routeRowThreadKey,
  };
}

/**
 * A subagent row: it reads its live shell like a sidebar row, but is never dragged or dropped on.
 * It always lists under its parent, so it offers no pin, snooze or settle. A task a linked
 * environment runs names that machine.
 */
export const NestedThreadRow = memo(function NestedThreadRow(
  props: ComponentProps<typeof SortableThreadRow>,
) {
  const {
    sortableId: _sortableId,
    sortableDisabled: _sortableDisabled,
    contextDrag: _contextDrag,
    ...rowProps
  } = props;
  const liveThread = useThreadShell(
    scopeThreadRef(rowProps.thread.environmentId, rowProps.thread.id),
  );
  return (
    <SidebarThreadRow
      {...rowProps}
      variant="slim"
      settlementSupported={false}
      snoozeSupported={false}
      pinningSupported={false}
      showsMachine={rowProps.thread.delegatedFrom != null}
      thread={liveThread ?? rowProps.thread}
    />
  );
});

/** The toggle under a parent row and, while it is open, the parent's subagents. */
export function SidebarSubthreads(props: {
  readonly parentKey: string;
  readonly childrenByParent: ReadonlyMap<string, readonly EnvironmentThreadShell[]>;
  readonly isExpanded: (key: string) => boolean;
  readonly onToggle: (key: string) => void;
  readonly renderRow: (thread: EnvironmentThreadShell, parentKey: string) => ReactNode;
  /** Threads above this list, so a lineage cycle ends. */
  readonly ancestors?: ReadonlySet<string> | undefined;
  readonly depth?: number | undefined;
}) {
  const { parentKey, childrenByParent, isExpanded, onToggle, renderRow } = props;
  const gt = useGT();
  const listId = useId();
  const ancestors = props.ancestors ?? new Set([parentKey]);
  const depth = props.depth ?? 1;
  const children = (childrenByParent.get(parentKey) ?? []).filter(
    (thread) => !ancestors.has(threadShellKey(thread)),
  );
  if (children.length === 0) return null;
  const expanded = isExpanded(parentKey);
  const workingCount = children.filter((thread) => {
    const status = resolveThreadListStatus(thread);
    return status === "preparing" || status === "working";
  }).length;
  const indent = depth <= MAX_SUBTHREAD_INDENT && "ps-5";
  return (
    <>
      <li className={cn("list-none", indent)}>
        <button
          type="button"
          data-sidebar-row={`subthreads:${parentKey}`}
          data-sidebar-parent={parentKey}
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          onClick={() => onToggle(parentKey)}
          className="flex h-6 w-full cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-left text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3 shrink-0 text-icon-muted", !expanded && "-rotate-90")}
          />
          <BotIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
          {gt`${plural(
            { count: children.length },
            {
              one: part`${{ count: children.length }} sub session`,
              other: part`${{ count: children.length }} sub sessions`,
            },
          )}`}
          {workingCount > 0 ? (
            <span
              role="img"
              aria-label={gt`${plural(
                { count: workingCount },
                {
                  one: part`${n} sub session running`,
                  other: part`${n} sub sessions running`,
                },
              )}`}
              className="ms-auto inline-flex shrink-0 items-center gap-1 font-medium text-info-foreground tabular-nums"
            >
              <CircleDashedIcon aria-hidden className="size-3 motion-safe:animate-status-pulse" />
              {workingCount}
            </span>
          ) : null}
        </button>
      </li>
      {expanded ? (
        <li className={cn("list-none", indent)}>
          <ul id={listId} role="presentation" className="flex flex-col gap-px">
            {children.map((thread) => {
              const key = threadShellKey(thread);
              return [
                renderRow(thread, parentKey),
                <SidebarSubthreads
                  key={`subthreads:${key}`}
                  parentKey={key}
                  childrenByParent={childrenByParent}
                  isExpanded={isExpanded}
                  onToggle={onToggle}
                  renderRow={renderRow}
                  ancestors={new Set([...ancestors, key])}
                  depth={depth + 1}
                />,
              ];
            })}
          </ul>
        </li>
      ) : null}
    </>
  );
}
