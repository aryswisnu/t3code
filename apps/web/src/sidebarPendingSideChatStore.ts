import { create } from "zustand";

import type { ScopedThreadRef } from "@t3tools/contracts";

import { isSameSidebarThreadRef } from "./sidebarPendingFileDropStore";

/**
 * A side chat the sidebar asked for. The thread's chat view starts it once it shows that thread,
 * so the side chat opens in the same panel, with the same settings, as its own side chat button.
 */
interface SidebarPendingSideChatStoreState {
  pending: ScopedThreadRef | null;
  requestSideChat: (threadRef: ScopedThreadRef) => void;
  consumeSideChatRequest: (threadRef: ScopedThreadRef) => boolean;
}

export const useSidebarPendingSideChatStore = create<SidebarPendingSideChatStoreState>()(
  (set, get) => ({
    pending: null,
    requestSideChat: (threadRef) => set({ pending: threadRef }),
    consumeSideChatRequest: (threadRef) => {
      const { pending } = get();
      if (pending === null || !isSameSidebarThreadRef(pending, threadRef)) return false;
      set({ pending: null });
      return true;
    },
  }),
);
