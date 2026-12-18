import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey as threadEntityKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadActivityTimestamp } from "@t3tools/client-runtime/state/thread-sort";

type SubthreadShell = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "id"
  | "lineage"
  | "archivedAt"
  | "createdAt"
  | "latestUserMessageAt"
  | "latestRun"
  | "updatedAt"
> & { readonly delegatedFrom?: EnvironmentThreadShell["delegatedFrom"] | undefined };

const NO_KEYS: ReadonlySet<string> = new Set();

const activityMs = (thread: SubthreadShell) =>
  Date.parse(resolveThreadActivityTimestamp(thread) ?? "") || 0;

const keyOf = (thread: Pick<SubthreadShell, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/**
 * The key of the thread a row nests under: a subagent's or side chat's parent, or the thread in a
 * linked environment that delegated a task. A task nests only where the thread lists hide it
 * (`delegatedUnderParent`, keyed by entity thread key), so it never lists twice or drops out of reach.
 */
function nestingParentKey(
  thread: SubthreadShell,
  delegatedUnderParent: ReadonlySet<string>,
): string | null {
  const { lineage, delegatedFrom } = thread;
  if (lineage.relationshipToParent === "subagent" || lineage.sideChat === true) {
    return lineage.parentThreadId === null
      ? null
      : keyOf({ environmentId: thread.environmentId, id: lineage.parentThreadId });
  }
  return delegatedFrom != null &&
    delegatedUnderParent.has(
      threadEntityKey({ environmentId: thread.environmentId, threadId: thread.id }),
    )
    ? keyOf({ environmentId: delegatedFrom.environmentId, id: delegatedFrom.threadId })
    : null;
}

/**
 * Subagent children, side chats, and tasks linked environments run, by their parent's thread key,
 * latest activity first, by the same timestamp each row shows. Workflow steps open inside their
 * run's view and bot threads under their bot, so they are left out.
 */
export function subagentChildrenByParent<T extends SubthreadShell>(
  threads: readonly T[],
  delegatedUnderParent: ReadonlySet<string> = NO_KEYS,
): ReadonlyMap<string, readonly T[]> {
  const byParent = new Map<string, T[]>();
  for (const thread of threads) {
    const { lineage } = thread;
    if (thread.archivedAt !== null || lineage.workflowStep === true || lineage.botId !== undefined)
      continue;
    const parentKey = nestingParentKey(thread, delegatedUnderParent);
    if (parentKey === null) continue;
    const siblings = byParent.get(parentKey);
    if (siblings) siblings.push(thread);
    else byParent.set(parentKey, [thread]);
  }
  for (const siblings of byParent.values()) {
    siblings.sort(
      (left, right) =>
        activityMs(right) - activityMs(left) ||
        right.createdAt.localeCompare(left.createdAt) ||
        keyOf(left).localeCompare(keyOf(right)),
    );
  }
  return byParent;
}

/**
 * The subagent rows an expanded parent shows below itself, depth first. A lineage cycle
 * stops at the first repeated thread.
 */
export function visibleSubthreads<T extends SubthreadShell>(
  parentKey: string,
  childrenByParent: ReadonlyMap<string, readonly T[]>,
  isExpanded: (key: string) => boolean,
): Array<{ readonly thread: T; readonly key: string; readonly depth: number }> {
  const rows: Array<{ readonly thread: T; readonly key: string; readonly depth: number }> = [];
  const seen = new Set([parentKey]);
  const visit = (key: string, depth: number) => {
    if (!isExpanded(key)) return;
    for (const thread of childrenByParent.get(key) ?? []) {
      const childKey = keyOf(thread);
      if (seen.has(childKey)) continue;
      seen.add(childKey);
      rows.push({ thread, key: childKey, depth });
      visit(childKey, depth + 1);
    }
  };
  visit(parentKey, 1);
  return rows;
}

/** The nesting ancestors of a thread, nearest first, up to its first listed ancestor. */
export function subagentAncestorKeys(
  threadKey: string,
  threads: readonly SubthreadShell[],
  delegatedUnderParent: ReadonlySet<string> = NO_KEYS,
): readonly string[] {
  const byKey = new Map(threads.map((thread) => [keyOf(thread), thread] as const));
  const ancestors: string[] = [];
  const seen = new Set([threadKey]);
  let thread = byKey.get(threadKey);
  while (thread !== undefined) {
    const parentKey = nestingParentKey(thread, delegatedUnderParent);
    if (parentKey === null || seen.has(parentKey)) break;
    seen.add(parentKey);
    ancestors.push(parentKey);
    thread = byKey.get(parentKey);
  }
  return ancestors;
}
