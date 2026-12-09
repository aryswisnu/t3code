import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  collapseThreadAncestry,
  resolveThreadAncestry,
  type ThreadAncestor,
} from "./threadAncestry.logic";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const ref = (id: string, environmentId = local) => scopeThreadRef(environmentId, ThreadId.make(id));

function shell(
  title: string,
  parent: string | null,
  delegatedFrom?: { environmentId: EnvironmentId; threadId: string; title: string },
) {
  return {
    title,
    lineage: {
      parentThreadId: parent === null ? null : ThreadId.make(parent),
      relationshipToParent: parent === null ? null : ("subagent" as const),
      rootThreadId: ThreadId.make("root"),
    },
    ...(delegatedFrom === undefined
      ? {}
      : { delegatedFrom: { ...delegatedFrom, threadId: ThreadId.make(delegatedFrom.threadId) } }),
  };
}

function ancestry(
  shells: Record<string, ReturnType<typeof shell>>,
  start: ScopedThreadRef,
  canOpen: ReadonlyArray<EnvironmentId> = [local],
) {
  return resolveThreadAncestry({
    ref: start,
    readShell: (target) => shells[scopedThreadKey(target)] ?? null,
    canOpenEnvironment: (environmentId) => canOpen.includes(environmentId),
  }).map(({ ref: { environmentId, threadId }, title }) => `${environmentId}:${threadId}=${title}`);
}

const key = (id: string, environmentId = local) => scopedThreadKey(ref(id, environmentId));

describe("resolveThreadAncestry", () => {
  it("walks subagent parents to the root, root first", () => {
    expect(
      ancestry(
        {
          [key("root")]: shell("Root", null),
          [key("middle")]: shell("Middle", "root"),
          [key("leaf")]: shell("Leaf", "middle"),
        },
        ref("leaf"),
      ),
    ).toEqual(["local:root=Root", "local:middle=Middle"]);
  });

  it("keeps an unloaded parent untitled and stops there, since only its shell names the next one", () => {
    expect(ancestry({ [key("leaf")]: shell("Leaf", "middle") }, ref("leaf"))).toEqual([
      "local:middle=null",
    ]);
  });

  it("stops at a cycle instead of looping", () => {
    expect(
      ancestry({ [key("a")]: shell("A", "b"), [key("b")]: shell("B", "a") }, ref("a")),
    ).toEqual(["local:b=B"]);
  });

  it("follows a delegation into an environment this client can open, then that thread's parents", () => {
    expect(
      ancestry(
        {
          [key("leaf")]: shell("Leaf", null, {
            environmentId: remote,
            threadId: "source",
            title: "Source at delegation",
          }),
          [key("source", remote)]: shell("Source now", "remote-root"),
          [key("remote-root", remote)]: shell("Remote root", null),
        },
        ref("leaf"),
        [local, remote],
      ),
    ).toEqual(["remote:remote-root=Remote root", "remote:source=Source now"]);
  });

  it("names an unloaded delegation source by its recorded title", () => {
    expect(
      ancestry(
        {
          [key("leaf")]: shell("Leaf", null, {
            environmentId: remote,
            threadId: "source",
            title: "Source at delegation",
          }),
        },
        ref("leaf"),
        [local, remote],
      ),
    ).toEqual(["remote:source=Source at delegation"]);
  });

  it("leaves out a delegation source in an environment this client cannot open", () => {
    expect(
      ancestry(
        {
          [key("leaf")]: shell("Leaf", null, {
            environmentId: remote,
            threadId: "source",
            title: "Source",
          }),
        },
        ref("leaf"),
      ),
    ).toEqual([]);
  });
});

describe("collapseThreadAncestry", () => {
  const chain = (count: number): ThreadAncestor[] =>
    Array.from({ length: count }, (_, index) => ({ ref: ref(`t${index}`), title: `T${index}` }));
  const titles = (ancestors: ReadonlyArray<ThreadAncestor>) => ancestors.map(({ title }) => title);

  it("shows up to two ancestors in full", () => {
    const { leading, collapsed, trailing } = collapseThreadAncestry(chain(2));
    expect([titles(leading), titles(collapsed), titles(trailing)]).toEqual([["T0", "T1"], [], []]);
  });

  it("keeps the root and direct parent of a longer chain and collapses the middle", () => {
    const { leading, collapsed, trailing } = collapseThreadAncestry(chain(4));
    expect([titles(leading), titles(collapsed), titles(trailing)]).toEqual([
      ["T0"],
      ["T1", "T2"],
      ["T3"],
    ]);
  });
});
