/** The narrowest a pane gets: a pane that would make its row narrower starts a new row. */
export const MIN_PANE_WIDTH = 480;
/** The shortest a row gets: more rows than fit make the pane area scroll. */
export const MIN_PANE_HEIGHT = 320;

export interface SplitLayout {
  /** How many panes each row holds, top to bottom. */
  readonly rows: ReadonlyArray<number>;
  /** Whether the rows need more than the height, so the pane area scrolls. */
  readonly scroll: boolean;
}

export interface SplitPaneSlot {
  readonly row: number;
  readonly column: number;
  /** How many panes share the slot's row. */
  readonly columns: number;
}

/**
 * Lays out `paneCount` panes in `width` by `height`: each row takes as many panes as fit at
 * `MIN_PANE_WIDTH`, and later panes start new rows at the bottom. Rows share the height evenly.
 */
export function computeSplitLayout(paneCount: number, width: number, height: number): SplitLayout {
  const perRow = Math.max(1, Math.floor(width / MIN_PANE_WIDTH));
  const rows: number[] = [];
  for (let left = paneCount; left > 0; left -= perRow) rows.push(Math.min(perRow, left));
  return { rows, scroll: rows.length * MIN_PANE_HEIGHT > height };
}

/** Each pane's row and column, in pane order. */
export function splitPaneSlots(rows: ReadonlyArray<number>): SplitPaneSlot[] {
  return rows.flatMap((columns, row) =>
    Array.from({ length: columns }, (_, column) => ({ row, column, columns })),
  );
}
