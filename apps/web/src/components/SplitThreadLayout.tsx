import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { useComposerHandleContext } from "../composerHandleContext";
import {
  computeSplitLayout,
  MIN_PANE_HEIGHT,
  splitPaneSlots,
  type SplitPaneSlot,
} from "../lib/splitViewLayout";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import {
  PRIMARY_PANE_ID,
  setActiveSplitPane,
  splitTargetKey,
  swapRouteIntoSplitPane,
  useSplitViewStore,
} from "../splitViewStore";
import type { ThreadRouteTarget } from "../threadRoutes";
import { SplitThreadPane } from "./SplitThreadPane";

function slotStyle(slot: SplitPaneSlot, rows: number): CSSProperties {
  return {
    top: `${(slot.row / rows) * 100}%`,
    height: `${100 / rows}%`,
    left: `${(slot.column / slot.columns) * 100}%`,
    width: `${100 / slot.columns}%`,
  };
}

const slotBorders = (slot: SplitPaneSlot) =>
  cn(slot.column > 0 && "border-l border-border", slot.row > 0 && "border-t border-border");

/**
 * The routed thread first, then the split panes in rows that fit the window. The routed thread
 * keeps one slot element whatever the panes do, so its chat never remounts.
 */
export function SplitThreadLayout(props: {
  readonly primary: ReactNode;
  readonly primaryTarget: ThreadRouteTarget;
}) {
  const { primaryTarget } = props;
  const primaryKey = splitTargetKey(primaryTarget);
  const allPanes = useSplitViewStore((state) => state.panes);
  // A pane showing the routed thread waits for the swap below instead of drawing it twice.
  const panes = allPanes.filter((pane) => splitTargetKey(pane.target) !== primaryKey);
  const activePaneId = useSplitViewStore((state) => state.activePaneId);

  const previousPrimary = useRef(primaryTarget);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a route change to a thread open in a pane gives that pane the thread the route left
  useEffect(() => {
    const previous = previousPrimary.current;
    previousPrimary.current = primaryTarget;
    if (splitTargetKey(previous) !== primaryKey) swapRouteIntoSplitPane(primaryTarget, previous);
  }, [primaryKey, primaryTarget]);

  const composerRef = useComposerHandleContext();
  const primaryFocusRequest = useSplitViewStore((state) =>
    state.focusRequest?.paneId === PRIMARY_PANE_ID ? state.focusRequest.nonce : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves keyboard focus into the routed thread's composer when a command reuses its draft
  useEffect(() => {
    if (primaryFocusRequest === null) return;
    composerRef?.current?.focusAtEnd();
    useSplitViewStore.setState({ focusRequest: null });
  }, [composerRef, primaryFocusRequest]);

  const [size, setSize] = useState({ width: 0, height: 0 });
  const measure = (node: HTMLElement | null) => {
    if (node === null) return;
    const update = () => {
      const width = Math.round(node.clientWidth);
      const height = Math.round(node.clientHeight);
      setSize((last) =>
        last.width === width && last.height === height ? last : { width, height },
      );
    };
    update();
    return observeResize(node, update);
  };

  const layout = computeSplitLayout(1 + panes.length, size.width, size.height);
  const slots = splitPaneSlots(layout.rows);
  const rows = layout.rows.length;
  const split = panes.length > 0;
  const primarySlot = slots[0]!;
  return (
    <div
      ref={measure}
      className={cn("relative min-h-0 flex-1", layout.scroll && "overflow-y-auto")}
    >
      <div
        className="relative h-full"
        style={layout.scroll ? { height: rows * MIN_PANE_HEIGHT } : undefined}
      >
        <div
          className={cn("absolute flex min-h-0 flex-col", slotBorders(primarySlot))}
          style={slotStyle(primarySlot, rows)}
          data-split-primary={split ? "" : undefined}
          onFocusCapture={() => setActiveSplitPane(PRIMARY_PANE_ID)}
          onPointerDownCapture={() => setActiveSplitPane(PRIMARY_PANE_ID)}
        >
          {props.primary}
          {split && activePaneId === PRIMARY_PANE_ID ? (
            <div className="pointer-events-none absolute inset-0 z-20 ring-1 ring-ring ring-inset" />
          ) : null}
        </div>
        {panes.map((pane, index) => {
          const slot = slots[index + 1]!;
          return (
            <SplitThreadPane
              key={pane.id}
              pane={pane}
              active={activePaneId === pane.id}
              style={slotStyle(slot, rows)}
              className={slotBorders(slot)}
            />
          );
        })}
      </div>
    </div>
  );
}
