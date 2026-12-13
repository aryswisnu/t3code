import { describe, expect, it } from "vite-plus/test";

import type { ContextMenuItem } from "@t3tools/contracts";

import {
  buildSidebarThreadMenuItems,
  buildSubthreadActionMenuItems,
  buildThreadActionMenuItems,
  threadActionRequiresOperate,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });

  it("offers split view only where the caller allows it, after the window actions", () => {
    const ids = (state: ThreadActionMenuState) =>
      buildThreadActionMenuItems(state).map((item) => item.id);
    expect(ids(baseState)).not.toContain("open-in-split");
    expect(
      ids({ ...baseState, canPopout: true, canOpenInSplit: true, branch: "main" }).slice(0, 3),
    ).toEqual(["popout", "open-in-split", "new-thread-on-branch"]);
  });

  it("offers a new sub-session only where the caller allows it, after split view", () => {
    const ids = (state: ThreadActionMenuState) =>
      buildThreadActionMenuItems(state).map((item) => item.id);
    expect(ids(baseState)).not.toContain("new-side-chat");
    expect(ids({ ...baseState, canOpenInSplit: true, canStartSideChat: true }).slice(0, 2)).toEqual(
      ["open-in-split", "new-side-chat"],
    );
    // Starting a side chat forks the thread on the server.
    expect(threadActionRequiresOperate("new-side-chat")).toBe(true);
  });

  it("lets read-only clients open a split pane", () => {
    expect(threadActionRequiresOperate("open-in-split")).toBe(false);
    const item = buildThreadActionMenuItems({
      ...baseState,
      canOperate: false,
      canOpenInSplit: true,
    }).find((candidate) => candidate.id === "open-in-split");
    expect(item?.disabled).toBeFalsy();
  });
});

describe("buildSubthreadActionMenuItems", () => {
  const subthreadState: ThreadActionMenuState = {
    ...baseState,
    canPopout: true,
    canOpenInSplit: true,
    canStartSideChat: true,
    branch: "main",
  };

  it("offers only pop-out, split view and copy, never a new sub-session", () => {
    const items = buildSubthreadActionMenuItems(subthreadState);
    expect(items.map((item) => item.id)).toEqual(["popout", "open-in-split", "copy"]);
    expect(items[0]?.label).toBe("Pop out into window");
    expect(items[0]?.separatorBefore).toBeUndefined();
    expect(items[2]?.separatorBefore).toBe(true);
  });

  it("starts with copy without a leading separator when no window actions apply", () => {
    const items = buildSubthreadActionMenuItems({
      ...subthreadState,
      canPopout: false,
      canOpenInSplit: false,
    });
    expect(items.map((item) => item.id)).toEqual(["copy"]);
    expect(items[0]?.separatorBefore).toBeUndefined();
  });

  it("keeps every item enabled for read-only clients, like the top-level menu", () => {
    const items = buildSubthreadActionMenuItems({ ...subthreadState, canOperate: false });
    expect(items.map((item) => item.id)).toEqual(["popout", "open-in-split", "copy"]);
    expect(items.every((item) => !item.disabled)).toBe(true);
  });
});

describe("buildSidebarThreadMenuItems", () => {
  it("keeps guest sharing, copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canShareWithGuest: true,
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "rename",
      "regenerate-title",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "archive",
      "delete",
    ]);
  });
});
