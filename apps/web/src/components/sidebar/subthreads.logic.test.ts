import { threadKey } from "@t3tools/client-runtime/state/entities";
import { BotId, EnvironmentId, isListedThreadLineage, ThreadId } from "@t3tools/contracts";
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
  overrides: {
    sideChat?: true;
    workflowStep?: true;
    bot?: true;
    archived?: true;
    createdAt?: string;
    latestUserMessageAt?: string;
  } = {},
) {
  const createdAt = overrides.createdAt ?? "2026-01-01T00:00:00.000Z";
  return {
    environmentId,
    id: ThreadId.make(id),
    archivedAt: overrides.archived ? "2026-01-02T00:00:00.000Z" : null,
    createdAt,
    updatedAt: createdAt,
    latestUserMessageAt: overrides.latestUserMessageAt ?? null,
    latestRun: null,
    lineage: {
      parentThreadId: parent === null ? null : ThreadId.make(parent),
      // A side chat is a fork of its parent, as thread.fork records it.
      relationshipToParent:
        parent === null ? null : overrides.sideChat ? ("fork" as const) : ("subagent" as const),
      rootThreadId: ThreadId.make("root"),
      ...(overrides.sideChat ? { sideChat: true } : {}),
      ...(overrides.workflowStep ? { workflowStep: true } : {}),
      ...(overrides.bot ? { botId: BotId.make("reviewer") } : {}),
    },
  };
}

const key = (id: string) => `local:${id}`;
const ids = (rows: ReadonlyArray<{ readonly key: string; readonly depth: number }>) =>
  rows.map((row) => `${row.key}@${row.depth}`);

describe("subagentChildrenByParent", () => {
  it("lists the child with the latest activity first, as the row's time shows", () => {
    const children = subagentChildrenByParent([
      shell("root", null),
      shell("newest-idle", "root", { createdAt: "2026-01-05T00:00:00.000Z" }),
      shell("old-but-active", "root", {
        createdAt: "2026-01-02T00:00:00.000Z",
        latestUserMessageAt: "2026-01-09T00:00:00.000Z",
      }),
      shell("tie-late", "root", { createdAt: "2026-01-03T00:00:00.000Z" }),
      shell("tie-early", "root", {
        createdAt: "2026-01-01T00:00:00.000Z",
        latestUserMessageAt: "2026-01-03T00:00:00.000Z",
      }),
    ]);
    expect(children.get(key("root"))?.map((thread) => thread.id)).toEqual([
      "old-but-active",
      "newest-idle",
      "tie-late",
      "tie-early",
    ]);
  });

  it("lists idle subagents and side chats newest first, without workflow steps", () => {
    const children = subagentChildrenByParent([
      shell("root", null),
      shell("late", "root", { createdAt: "2026-01-04T00:00:00.000Z" }),
      shell("side", "root", { sideChat: true, createdAt: "2026-01-03T00:00:00.000Z" }),
      shell("early", "root", { createdAt: "2026-01-02T00:00:00.000Z" }),
      shell("step", "root", { workflowStep: true }),
      shell("archived", "root", { archived: true }),
      shell("archived-side", "root", { sideChat: true, archived: true }),
    ]);
    expect(children.get(key("root"))?.map((thread) => thread.id)).toEqual([
      "late",
      "side",
      "early",
    ]);
    expect(children.has(key("early"))).toBe(false);
  });

  it("leaves out bot threads, which live under their bot in the Bots view", () => {
    const children = subagentChildrenByParent([
      shell("root", null),
      shell("helper", "root"),
      shell("bot-task", "root", { bot: true }),
    ]);
    expect(children.get(key("root"))?.map((thread) => thread.id)).toEqual(["helper"]);
  });

  it("nests side chats only where the thread lists leave them out", () => {
    // Thread lists drop unlisted lineages, so a nested side chat never also gets its own row.
    const side = shell("side", "root", { sideChat: true });
    expect(isListedThreadLineage(side.lineage)).toBe(false);
    expect(subagentAncestorKeys(key("side"), [shell("root", null), side])).toEqual([key("root")]);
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
      `${key("sibling")}@1`,
      `${key("child")}@1`,
      `${key("grandchild")}@2`,
    ]);
    // A collapsed child keeps its own children out while its parent stays open.
    expect(
      ids(visibleSubthreads(key("root"), children, (candidate) => candidate === key("root"))),
    ).toEqual([`${key("sibling")}@1`, `${key("child")}@1`]);
    expect(visibleSubthreads(key("root"), children, () => false)).toEqual([]);
  });

  it("stops at a lineage cycle", () => {
    const cycle = subagentChildrenByParent([shell("a", "b"), shell("b", "a")]);
    expect(ids(visibleSubthreads(key("a"), cycle, () => true))).toEqual([`${key("b")}@1`]);
  });
});

describe("tasks delegated from another environment", () => {
  const orchestrator = shell("orchestrator", null);
  const delegated = (id: string, createdAt = "2026-01-01T00:00:00.000Z") => ({
    ...shell(id, null, { createdAt }),
    environmentId: EnvironmentId.make("mini"),
    delegatedFrom: { environmentId, threadId: ThreadId.make("orchestrator"), title: "Plan" },
  });
  // Keyed like delegatedUnderParent, which is not the sidebar's row key.
  const listedUnder = new Set(
    ["task-a", "task-b"].map((id) =>
      threadKey({ environmentId: EnvironmentId.make("mini"), threadId: ThreadId.make(id) }),
    ),
  );

  it("nests a task under its orchestrator in another environment", () => {
    const children = subagentChildrenByParent(
      [orchestrator, delegated("task-b", "2026-01-03T00:00:00.000Z"), delegated("task-a")],
      listedUnder,
    );
    expect(children.get(key("orchestrator"))?.map((thread) => thread.id)).toEqual([
      "task-b",
      "task-a",
    ]);
  });

  it("leaves a task whose orchestrator the lists cannot show on its own row", () => {
    // Not in delegatedUnderParent: the thread list keeps it, so nesting it would list it twice.
    const children = subagentChildrenByParent([orchestrator, delegated("task-c")], listedUnder);
    expect(children.has(key("orchestrator"))).toBe(false);
  });

  it("opens the orchestrator for its open task", () => {
    expect(
      subagentAncestorKeys("mini:task-a", [orchestrator, delegated("task-a")], listedUnder),
    ).toEqual([key("orchestrator")]);
    expect(
      subagentAncestorKeys("mini:task-c", [orchestrator, delegated("task-c")], listedUnder),
    ).toEqual([]);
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
