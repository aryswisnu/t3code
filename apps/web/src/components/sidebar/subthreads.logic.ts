import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

type SubthreadShell = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "lineage" | "archivedAt" | "createdAt"
>;

const keyOf = (thread: Pick<SubthreadShell, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/**
 * Subagent children by their parent's thread key, oldest first. Side chats and workflow steps
 * open inside their parent's view, so they are left out.
 */
export function subagentChildrenByParent<T extends SubthreadShell>(
  threads: readonly T[],
): ReadonlyMap<string, readonly T[]> {
  const byParent = new Map<string, T[]>();
  for (const thread of threads) {
    const { lineage } = thread;
    if (
      thread.archivedAt !== null ||
      lineage.relationshipToParent !== "subagent" ||
      lineage.parentThreadId === null ||
      lineage.sideChat === true ||
      lineage.workflowStep === true
    ) {
      continue;
    }
    const parentKey = keyOf({ environmentId: thread.environmentId, id: lineage.parentThreadId });
    const siblings = byParent.get(parentKey);
    if (siblings) siblings.push(thread);
    else byParent.set(parentKey, [thread]);
  }
  for (const siblings of byParent.values()) {
    siblings.sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || keyOf(left).localeCompare(keyOf(right)),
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

/** The subagent ancestors of a thread, nearest first, up to its first non-subagent ancestor. */
export function subagentAncestorKeys(
  threadKey: string,
  threads: readonly SubthreadShell[],
): readonly string[] {
  const byKey = new Map(threads.map((thread) => [keyOf(thread), thread] as const));
  const ancestors: string[] = [];
  const seen = new Set([threadKey]);
  let thread = byKey.get(threadKey);
  while (
    thread !== undefined &&
    thread.lineage.relationshipToParent === "subagent" &&
    thread.lineage.parentThreadId !== null
  ) {
    const parentKey = keyOf({
      environmentId: thread.environmentId,
      id: thread.lineage.parentThreadId,
    });
    if (seen.has(parentKey)) break;
    seen.add(parentKey);
    ancestors.push(parentKey);
    thread = byKey.get(parentKey);
  }
  return ancestors;
}
