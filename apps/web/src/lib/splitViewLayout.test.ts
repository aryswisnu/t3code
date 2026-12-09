import { describe, expect, it } from "vite-plus/test";

import {
  computeSplitLayout,
  MIN_PANE_HEIGHT,
  MIN_PANE_WIDTH,
  splitPaneSlots,
} from "./splitViewLayout";

describe("computeSplitLayout", () => {
  it.each([
    { panes: 1, width: 1440, height: 900, rows: [1], scroll: false },
    { panes: 3, width: 1440, height: 900, rows: [3], scroll: false },
    { panes: 4, width: 1440, height: 900, rows: [3, 1], scroll: false },
    { panes: 3, width: 1200, height: 900, rows: [2, 1], scroll: false },
    { panes: 2, width: 800, height: 900, rows: [1, 1], scroll: false },
    // Exactly two minimum widths still fit side by side.
    { panes: 2, width: 2 * MIN_PANE_WIDTH, height: 900, rows: [2], scroll: false },
    { panes: 2, width: 2 * MIN_PANE_WIDTH - 1, height: 900, rows: [1, 1], scroll: false },
    // Narrower than one pane still shows it, never hides it.
    { panes: 2, width: 300, height: 900, rows: [1, 1], scroll: false },
    // Rows exactly at the minimum height do not scroll; one more row does.
    { panes: 2, width: 800, height: 2 * MIN_PANE_HEIGHT, rows: [1, 1], scroll: false },
    { panes: 3, width: 800, height: 2 * MIN_PANE_HEIGHT, rows: [1, 1, 1], scroll: true },
    { panes: 3, width: 800, height: 500, rows: [1, 1, 1], scroll: true },
  ])("$panes panes in $width x $height -> rows $rows, scroll $scroll", (row) => {
    expect(computeSplitLayout(row.panes, row.width, row.height)).toEqual({
      rows: row.rows,
      scroll: row.scroll,
    });
  });
});

describe("splitPaneSlots", () => {
  it("places panes left to right, then in new rows at the bottom", () => {
    expect(splitPaneSlots([2, 1])).toEqual([
      { row: 0, column: 0, columns: 2 },
      { row: 0, column: 1, columns: 2 },
      { row: 1, column: 0, columns: 1 },
    ]);
  });
});
