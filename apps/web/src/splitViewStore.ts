import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useShallow } from "zustand/react/shallow";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { DraftId } from "./composerDraftStore";
import { resolveStorage } from "./lib/storage";
import { randomUUID } from "./lib/utils";
import type { ThreadRouteTarget } from "./threadRoutes";

/** The routed thread's pane. It is always first and is not in `panes`. */
export const PRIMARY_PANE_ID = "primary";

export interface SplitPane {
  /** Stays the same while a draft in the pane becomes its thread, so the chat stays mounted. */
  readonly id: string;
  readonly target: ThreadRouteTarget;
}

interface SplitViewState {
  /** The panes after the routed thread, in order. */
  readonly panes: ReadonlyArray<SplitPane>;
  /** The pane that last took focus or a pointer press. */
  readonly activePaneId: string;
  /** A pane whose composer should take focus; the nonce repeats a request for the same pane. */
  readonly focusRequest: { readonly paneId: string; readonly nonce: number } | null;
}

export const useSplitViewStore = create<SplitViewState>()(
  persist(
    (): SplitViewState => ({ panes: [], activePaneId: PRIMARY_PANE_ID, focusRequest: null }),
    {
      name: "t3code:split-view:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      version: 1,
      partialize: ({ panes }) => ({ panes }),
      merge: (persisted, current) => ({
        ...current,
        panes: readPersistedPanes((persisted as { panes?: unknown } | null)?.panes),
      }),
    },
  ),
);

function readPersistedPanes(value: unknown): SplitPane[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): SplitPane[] => {
    const id: unknown = entry?.id;
    const target: unknown = entry?.target;
    if (typeof id !== "string" || typeof target !== "object" || target === null) return [];
    const { kind, draftId, threadRef } = target as Record<string, unknown>;
    if (kind === "draft" && typeof draftId === "string") {
      return [{ id, target: { kind, draftId: DraftId.make(draftId) } }];
    }
    const ref = threadRef as Record<string, unknown> | null | undefined;
    if (
      kind === "server" &&
      typeof ref?.environmentId === "string" &&
      typeof ref.threadId === "string"
    ) {
      const scoped = scopeThreadRef(
        EnvironmentId.make(ref.environmentId),
        ThreadId.make(ref.threadId),
      );
      return [{ id, target: { kind, threadRef: scoped } }];
    }
    return [];
  });
}

export function splitTargetKey(target: ThreadRouteTarget): string {
  return target.kind === "server" ? scopedThreadKey(target.threadRef) : `draft:${target.draftId}`;
}

let focusNonce = 0;

function focusPane(paneId: string) {
  focusNonce += 1;
  useSplitViewStore.setState({
    activePaneId: paneId,
    focusRequest: { paneId, nonce: focusNonce },
  });
}

/**
 * Shows `target` in a new pane after the others. A target already on screen, in a pane or as the
 * routed `primary`, gets focus instead of a second pane.
 */
export function openInSplitPane(target: ThreadRouteTarget, primary: ThreadRouteTarget | null) {
  const key = splitTargetKey(target);
  if (primary !== null && splitTargetKey(primary) === key) {
    focusPane(PRIMARY_PANE_ID);
    return;
  }
  const existing = useSplitViewStore
    .getState()
    .panes.find((pane) => splitTargetKey(pane.target) === key);
  if (existing) {
    focusPane(existing.id);
    return;
  }
  const pane = { id: randomUUID(), target };
  useSplitViewStore.setState((state) => ({ panes: [...state.panes, pane] }));
  focusPane(pane.id);
}

export function closeSplitPane(paneId: string) {
  useSplitViewStore.setState((state) => ({
    panes: state.panes.filter((pane) => pane.id !== paneId),
    activePaneId: state.activePaneId === paneId ? PRIMARY_PANE_ID : state.activePaneId,
  }));
}

/** Follows a draft in a pane to the thread it became, in the same pane. */
export function followPromotedSplitPane(paneId: string, target: ThreadRouteTarget) {
  useSplitViewStore.setState((state) => ({
    panes: state.panes.map((pane) => (pane.id === paneId ? { id: pane.id, target } : pane)),
  }));
}

/**
 * The route moved from `previous` to `next`. When `next` was in a pane, that pane takes `previous`,
 * so making a pane's thread the route swaps the two.
 */
export function swapRouteIntoSplitPane(next: ThreadRouteTarget, previous: ThreadRouteTarget) {
  const key = splitTargetKey(next);
  const { panes, activePaneId } = useSplitViewStore.getState();
  const index = panes.findIndex((pane) => splitTargetKey(pane.target) === key);
  if (index === -1) return;
  const replaced = panes[index]!;
  const pane = { id: randomUUID(), target: previous };
  useSplitViewStore.setState({
    panes: panes.map((entry, entryIndex) => (entryIndex === index ? pane : entry)),
    activePaneId: activePaneId === replaced.id ? PRIMARY_PANE_ID : activePaneId,
  });
}

export function setActiveSplitPane(paneId: string) {
  if (useSplitViewStore.getState().activePaneId !== paneId) {
    useSplitViewStore.setState({ activePaneId: paneId });
  }
}

/** The pane that has focus, or null for the routed thread's pane. */
export function readActiveSplitPane(): SplitPane | null {
  const { panes, activePaneId } = useSplitViewStore.getState();
  return panes.find((pane) => pane.id === activePaneId) ?? null;
}

/** Keys of the server threads open in panes, for the sidebar's highlight. */
export function useSplitPaneThreadKeys(): ReadonlyArray<string> {
  return useSplitViewStore(
    useShallow((state) =>
      state.panes.flatMap((pane) =>
        pane.target.kind === "server" ? [scopedThreadKey(pane.target.threadRef)] : [],
      ),
    ),
  );
}
