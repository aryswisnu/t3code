import { beforeEach, describe, expect, it } from "vite-plus/test";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { useSidebarPendingSideChatStore } from "./sidebarPendingSideChatStore";

const refOf = (threadId: string) =>
  scopeThreadRef(EnvironmentId.make("local"), ThreadId.make(threadId));

beforeEach(() => {
  useSidebarPendingSideChatStore.setState({ pending: null });
});

describe("sidebarPendingSideChatStore", () => {
  it("hands a request only to its own thread, and only once", () => {
    const store = useSidebarPendingSideChatStore.getState();
    store.requestSideChat(refOf("a"));
    expect(store.consumeSideChatRequest(refOf("b"))).toBe(false);
    expect(store.consumeSideChatRequest(refOf("a"))).toBe(true);
    // A second chat view of the same thread must not start a second side chat.
    expect(store.consumeSideChatRequest(refOf("a"))).toBe(false);
  });

  it("keeps only the latest request", () => {
    const store = useSidebarPendingSideChatStore.getState();
    store.requestSideChat(refOf("a"));
    store.requestSideChat(refOf("b"));
    expect(store.consumeSideChatRequest(refOf("a"))).toBe(false);
    expect(store.consumeSideChatRequest(refOf("b"))).toBe(true);
  });
});
