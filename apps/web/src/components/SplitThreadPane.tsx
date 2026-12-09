import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { useComposerDraftStore } from "../composerDraftStore";
import { ComposerHandleContext } from "../composerHandleContext";
import { useDiffPanelStore } from "../diffPanelStore";
import { useStableCallback } from "../hooks/useStableCallback";
import type { SideChatParentPanel } from "../lib/sideChatPane";
import { cn } from "../lib/utils";
import { useRightPanelStore } from "../rightPanelStore";
import {
  closeSplitPane,
  followPromotedSplitPane,
  setActiveSplitPane,
  useSplitViewStore,
  type SplitPane,
} from "../splitViewStore";
import { useQuietThreadShell } from "../state/entities";
import { useEnvironmentShellStatus } from "../state/shell";
import { environmentThreadShells, useEnvironmentThread } from "../state/threads";
import { useThreadPopout } from "../threadPopoutStore";
import {
  buildThreadRouteParams,
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
} from "../threadRoutes";
import ChatView from "./ChatView";
import { PoppedOutThreadState } from "./ThreadPopoutHost";
import { useOpenThreadFamily } from "./ThreadRouteView";
import { BackgroundThreadContext } from "./chat/backgroundThread";
import type { ChatComposerHandle } from "./chat/ChatComposer";
import { closeThreadFindIn } from "./chat/threadFindStore";
import { Button } from "./ui/button";

/**
 * A thread or draft beside the routed thread. Its chat is embedded, so the route keeps the right
 * panel, the terminal and the thread commands; anything that needs them makes this thread the route.
 */
export function SplitThreadPane(props: {
  readonly pane: SplitPane;
  readonly active: boolean;
  readonly style: CSSProperties;
  readonly className?: string;
}) {
  const { pane } = props;
  const { target } = pane;
  const gt = useGT();
  const navigate = useNavigate();
  const draftId = target.kind === "draft" ? target.draftId : null;
  const draftSession = useComposerDraftStore((store) =>
    draftId === null ? null : store.getDraftSession(draftId),
  );
  const draftRedirect = useComposerDraftStore((store) =>
    draftId === null ? null : store.getPromotedDraftRedirect(draftId),
  );
  // A draft that became its thread shows that thread, as the route does.
  const serverRef =
    target.kind === "server" ? target.threadRef : draftSession === null ? draftRedirect : null;
  const threadRef =
    serverRef ??
    (draftSession ? scopeThreadRef(draftSession.environmentId, draftSession.threadId) : null);
  const shell = useQuietThreadShell(serverRef);
  const bootstrapComplete = isThreadRouteSnapshotAuthoritative(
    useEnvironmentShellStatus(serverRef?.environmentId ?? null),
  );
  // An archived, deleted or older settled thread leaves the shell, so its own detail says which.
  const unlistedDetail = useEnvironmentThread(
    shell === null ? (serverRef?.environmentId ?? null) : null,
    shell === null ? (serverRef?.threadId ?? null) : null,
  );
  useOpenThreadFamily(serverRef, bootstrapComplete && shell === null);
  const draftThread = useComposerDraftStore((store) =>
    serverRef ? store.getDraftThreadByRef(serverRef) : null,
  );
  const hidden = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom).has(
    serverRef ? threadKey(serverRef) : "",
  );
  const gone =
    threadRef === null ||
    (serverRef !== null &&
      (hidden ||
        resolveThreadRouteRenderState({
          bootstrapComplete,
          serverThreadExists: shell !== null,
          serverThreadDeleted: shell?.deletedAt != null,
          unlistedThreadDetail: unlistedDetail,
          draftThreadExists: draftThread !== null,
        }) === "missing"));
  const promoted = target.kind === "draft" && draftSession === null ? draftRedirect : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the pane once its thread is deleted, archived or hidden, and keeps the thread a draft became
  useEffect(() => {
    if (gone) closeSplitPane(pane.id);
    else if (promoted) followPromotedSplitPane(pane.id, { kind: "server", threadRef: promoted });
  }, [gone, pane.id, promoted]);

  const paneKey = threadRef === null ? null : scopedThreadKey(threadRef);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes this thread's find with its pane, as a side chat pane does
  useEffect(() => {
    if (paneKey === null) return;
    return () => closeThreadFindIn(paneKey);
  }, [paneKey]);

  const composerRef = useRef<ChatComposerHandle | null>(null);
  const focusRequest = useSplitViewStore((state) =>
    state.focusRequest?.paneId === pane.id ? state.focusRequest.nonce : null,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves keyboard focus into this pane's composer when a command opens or reuses the pane
  useEffect(() => {
    if (focusRequest === null) return;
    composerRef.current?.focusAtEnd();
    useSplitViewStore.setState({ focusRequest: null });
  }, [focusRequest]);

  const makeMain = useStableCallback(() => {
    if (serverRef) {
      void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(serverRef) });
    } else if (draftId !== null) {
      void navigate({ to: "/draft/$draftId", params: { draftId } });
    }
  });
  // The right panel belongs to the routed thread, so opening something in it makes this the route.
  const panelOpen = useRightPanelStore(
    (state) => paneKey !== null && state.byThreadKey[paneKey]?.isOpen === true,
  );
  const panelActions = useRightPanelStore((state) =>
    paneKey === null ? 0 : (state.userActionRevisionByThreadKey[paneKey] ?? 0),
  );
  const [panelActionsAtOpen] = useState(panelActions);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- makes this thread the route when its chat opens something in the right panel
  useEffect(() => {
    if (panelOpen && panelActions !== panelActionsAtOpen) makeMain();
  }, [makeMain, panelActions, panelActionsAtOpen, panelOpen]);

  const poppedOut = useThreadPopout(serverRef) !== undefined;
  if (gone || threadRef === null) return null;
  const panel: SideChatParentPanel = {
    hostRef: threadRef,
    openToolDiff: (toolTarget) => {
      makeMain();
      useDiffPanelStore.getState().selectToolCall(threadRef, toolTarget);
      useRightPanelStore.getState().open(threadRef, "diff");
    },
    runShellCommand: makeMain,
  };
  const title = shell?.title ?? (serverRef === null ? gt`New thread` : "");
  return (
    <section
      data-side-chat-pane={threadRef.threadId}
      data-testid="split-pane"
      aria-label={title}
      className={cn("absolute flex min-h-0 flex-col", props.className)}
      style={props.style}
      onFocusCapture={() => setActiveSplitPane(pane.id)}
      onPointerDownCapture={() => setActiveSplitPane(pane.id)}
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/60 pr-1.5 pl-3">
        <h2 className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{title}</h2>
        <Button variant="ghost-muted" size="xs" onClick={makeMain}>
          <T>Make main</T>
        </Button>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={gt`Close pane`}
          onClick={() => closeSplitPane(pane.id)}
        >
          <XIcon />
        </Button>
      </div>
      {poppedOut && serverRef ? (
        <PoppedOutThreadState threadRef={serverRef} />
      ) : (
        <BackgroundThreadContext value>
          <ComposerHandleContext value={composerRef}>
            {/* One element for the draft and the thread it becomes, so the chat stays mounted. */}
            <ChatView
              environmentId={threadRef.environmentId}
              threadId={threadRef.threadId}
              {...(serverRef === null && draftId !== null
                ? { routeKind: "draft" as const, draftId }
                : { routeKind: "server" as const })}
              embedded={panel}
            />
          </ComposerHandleContext>
        </BackgroundThreadContext>
      )}
      {props.active ? (
        <div className="pointer-events-none absolute inset-0 z-20 ring-1 ring-ring ring-inset" />
      ) : null}
    </section>
  );
}
