import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  OrchestrationV2DelegatedFrom,
  OrchestrationV2ThreadShell,
  ScopedThreadRef,
} from "@t3tools/contracts";

export interface ThreadAncestor {
  readonly ref: ScopedThreadRef;
  /** Null when this client has neither the thread nor a recorded title for it. */
  readonly title: string | null;
}

interface AncestryShell {
  readonly title: string;
  readonly lineage: Pick<
    OrchestrationV2ThreadShell["lineage"],
    "parentThreadId" | "relationshipToParent"
  >;
  readonly delegatedFrom?: OrchestrationV2DelegatedFrom | null | undefined;
}

/**
 * The threads above `ref`, root first: subagent parents in the same environment, then the
 * thread a linked environment delegated from, when this client can open that environment.
 * The walk stops at a thread it cannot read, since only its shell names the next parent.
 */
export function resolveThreadAncestry(input: {
  readonly ref: ScopedThreadRef;
  readonly readShell: (ref: ScopedThreadRef) => AncestryShell | null;
  readonly canOpenEnvironment: (environmentId: EnvironmentId) => boolean;
}): ReadonlyArray<ThreadAncestor> {
  const ancestors: ThreadAncestor[] = [];
  const seen = new Set([scopedThreadKey(input.ref)]);
  let current: { ref: ScopedThreadRef; shell: AncestryShell | null } = {
    ref: input.ref,
    shell: input.readShell(input.ref),
  };
  while (current.shell !== null) {
    const { lineage, delegatedFrom } = current.shell;
    const parent =
      lineage.relationshipToParent === "subagent" && lineage.parentThreadId !== null
        ? {
            ref: scopeThreadRef(current.ref.environmentId, lineage.parentThreadId),
            recordedTitle: null,
          }
        : delegatedFrom != null && input.canOpenEnvironment(delegatedFrom.environmentId)
          ? {
              ref: scopeThreadRef(delegatedFrom.environmentId, delegatedFrom.threadId),
              recordedTitle: delegatedFrom.title,
            }
          : null;
    if (parent === null || seen.has(scopedThreadKey(parent.ref))) break;
    seen.add(scopedThreadKey(parent.ref));
    const shell = input.readShell(parent.ref);
    ancestors.push({ ref: parent.ref, title: shell?.title ?? parent.recordedTitle });
    current = { ref: parent.ref, shell };
  }
  return ancestors.toReversed();
}

/** A chain of more than two ancestors shows its root and direct parent; the rest collapse. */
export function collapseThreadAncestry(ancestors: ReadonlyArray<ThreadAncestor>): {
  readonly leading: ReadonlyArray<ThreadAncestor>;
  readonly collapsed: ReadonlyArray<ThreadAncestor>;
  readonly trailing: ReadonlyArray<ThreadAncestor>;
} {
  if (ancestors.length <= 2) return { leading: ancestors, collapsed: [], trailing: [] };
  return {
    leading: ancestors.slice(0, 1),
    collapsed: ancestors.slice(1, -1),
    trailing: ancestors.slice(-1),
  };
}
