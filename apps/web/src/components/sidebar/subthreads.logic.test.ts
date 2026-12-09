import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  subagentAncestorKeys,
  subagentChildrenByParent,
  visibleSubthreads,
} from "./subthreads.logic";

const environmentId = EnvironmentId.make("local");

function shell(
  id: string,
  parent: string | null,
  overrides: { sideChat?: true; workflowStep?: true; archived?: true; createdAt?: string } = {},
) {
  return {
    environmentId,
    id: ThreadId.make(id),
    archivedAt: overrides.archived ? "2026-01-02T00:00:00.000Z" : null,
    createdAt: overrides.createdAt ?? "2026-01-01T00:00:00.000Z",
    lineage: {
      parentThreadId: parent === null ? null : ThreadId.make(parent),
      relationshipToParent: parent === null ? null : ("subagent" as const),
      rootThreadId: ThreadId.make("root"),
      ...(overrides.sideChat ? { sideChat: true } : {}),
      ...(overrides.workflowStep ? { workflowStep: true } : {}),
    },
  };
}

const key = (id: string) => `local:${id}`;
const ids = (rows: ReadonlyArray<{ readonly key: string; readonly depth: number }>) =>
  rows.map((row) => `${row.key}@${row.depth}`);

describe("subagentChildrenByParent", () => {
  it("lists only subagents that open on their own, oldest first", () => {
    const children = subagentChildrenByParent([
      shell("root", null),
      shell("late", "root", { createdAt: "2026-01-03T00:00:00.000Z" }),
      shell("early", "root", { createdAt: "2026-01-02T00:00:00.000Z" }),
      shell("side", "root", { sideChat: true }),
      shell("step", "root", { workflowStep: true }),
      shell("archived", "root", { archived: true }),
    ]);
    expect(children.get(key("root"))?.map((thread) => thread.id)).toEqual(["early", "late"]);
    expect(children.has(key("early"))).toBe(false);
  });
});

describe("visibleSubthreads", () => {
  const threads = [
    shell("root", null),
    shell("child", "root"),
    shell("grandchild", "child"),
    shell("sibling", "root", { createdAt: "2026-01-02T00:00:00.000Z" }),
  ];
  const children = subagentChildrenByParent(threads);

  it("nests grandchildren under their own expanded parent", () => {
    expect(ids(visibleSubthreads(key("root"), children, () => true))).toEqual([
      `${key("child")}@1`,
      `${key("grandchild")}@2`,
      `${key("sibling")}@1`,
    ]);
    // A collapsed child keeps its own children out while its parent stays open.
    expect(
      ids(visibleSubthreads(key("root"), children, (candidate) => candidate === key("root"))),
    ).toEqual([`${key("child")}@1`, `${key("sibling")}@1`]);
    expect(visibleSubthreads(key("root"), children, () => false)).toEqual([]);
  });

  it("stops at a lineage cycle", () => {
    const cycle = subagentChildrenByParent([shell("a", "b"), shell("b", "a")]);
    expect(ids(visibleSubthreads(key("a"), cycle, () => true))).toEqual([`${key("b")}@1`]);
  });
});

describe("subagentAncestorKeys", () => {
  it("walks up to the first listed ancestor and survives a cycle", () => {
    const threads = [shell("root", null), shell("child", "root"), shell("grandchild", "child")];
    expect(subagentAncestorKeys(key("grandchild"), threads)).toEqual([key("child"), key("root")]);
    expect(subagentAncestorKeys(key("root"), threads)).toEqual([]);
    expect(subagentAncestorKeys(key("a"), [shell("a", "b"), shell("b", "a")])).toEqual([key("b")]);
  });
});
