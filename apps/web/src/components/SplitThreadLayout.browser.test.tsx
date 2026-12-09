import { createMemoryHistory } from "@tanstack/react-router";
import { ORCHESTRATION_V2_WS_METHODS, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform takes seconds; importing it here keeps
// that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { subscribeDraftThreadPromotion, useComposerDraftStore } from "~/composerDraftStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadShells } from "~/state/threads";
import { getRouter } from "~/router";
import { installChatRouteCommands } from "~/shortcuts/chatRouteCommands";
import { PRIMARY_PANE_ID, useSplitViewStore } from "~/splitViewStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import type * as Context from "effect/Context";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const STORAGE_KEY = "t3code:split-view:v1";
const insertText = (text: string) => cdp().send("Input.insertText", { text });
const threadA = threadWithHistory("split-a", 1);
const threadB = threadWithHistory("split-b", 1);
const panes = page.getByTestId("split-pane");
const primaryEditor = page.getByRole("textbox", { name: `Message ${threadA.title}`, exact: true });

async function renderApp(path: string) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  // The app's bootstrap installs these; AppRoot alone does not.
  const uninstallCommands = installChatRouteCommands(router);
  // A new draft waits for the project's t3.json before it sends; this project has none.
  const projectFile = answerRpc(WS_METHODS.projectsReadFile, () =>
    Effect.succeed({
      relativePath: "t3.json",
      contents: "",
      byteLength: 0,
      truncated: false,
      exists: false,
    }),
  );
  const screen = await render(<AppRoot router={router} />, { router: false });
  const app = {
    [Symbol.asyncDispose]: async () => {
      uninstallCommands();
      projectFile[Symbol.dispose]();
      await screen[Symbol.asyncDispose]();
    },
  };
  return { app, router };
}

const newInSplit = () => userEvent.keyboard("{ControlOrMeta>}{Shift>}n{/Shift}{/ControlOrMeta}");

/** Starts the test with the route alone and leaves no panes behind. */
function freshSplitView(): Disposable {
  const reset = () => {
    useSplitViewStore.setState({ panes: [], activePaneId: PRIMARY_PANE_ID, focusRequest: null });
    localStorage.removeItem(STORAGE_KEY);
  };
  reset();
  return { [Symbol.dispose]: reset };
}

it("mod+shift+n opens a new draft in a pane and keeps the route thread on screen", async () => {
  await page.viewport(1440, 900);
  using _split = freshSplitView();
  using _environment = installFakeEnvironment([threadA, threadB]);
  const { app, router } = await renderApp(`/${ENVIRONMENT_ID}/${threadA.id}`);
  await using _app = app;
  await expect.element(page.getByText(`Answer 0 for ${threadA.id}.`)).toBeVisible();
  await userEvent.click(primaryEditor);
  await insertText("keep me");
  const primaryNode = primaryEditor.element();

  await newInSplit();

  await expect.element(panes).toHaveLength(1);
  const paneEditor = panes.first().getByTestId("composer-editor");
  await expect.element(paneEditor).toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${threadA.id}`);
  await expect.element(page.getByText(`Answer 0 for ${threadA.id}.`)).toBeVisible();
  // The route thread's chat stayed mounted: same composer node, same unsent text.
  expect(primaryEditor.element()).toBe(primaryNode);
  expect(primaryNode.textContent).toContain("keep me");

  // Typing in the pane stays in the pane's draft.
  await userEvent.click(paneEditor);
  await insertText("pane text");
  expect(primaryNode.textContent).not.toContain("pane text");
  expect(paneEditor.element().textContent).toContain("pane text");

  // Always adds a pane; an empty draft that is already open gets focus instead of a second pane.
  await newInSplit();
  await expect.element(panes).toHaveLength(2);
  await newInSplit();
  await expect.element(panes).toHaveLength(2);
  expect(panes.nth(1).getByTestId("composer-editor").element()).toBe(document.activeElement);

  await panes.first().getByRole("button", { name: "Close pane" }).click();
  await expect.element(panes).toHaveLength(1);
  expect(primaryEditor.element()).toBe(primaryNode);
});

it("Option+click opens a thread in a pane, and Make main swaps it with the route thread", async () => {
  await page.viewport(1440, 900);
  using _split = freshSplitView();
  using _environment = installFakeEnvironment([threadA, threadB]);
  const { app, router } = await renderApp(`/${ENVIRONMENT_ID}/${threadA.id}`);
  await using _app = app;
  await expect.element(page.getByText(`Answer 0 for ${threadA.id}.`)).toBeVisible();
  const primaryNode = primaryEditor.element();
  const sidebarRow = (title: string) =>
    page.getByRole("button", { name: new RegExp(`^${title}`) }).first();

  await userEvent.click(sidebarRow(threadB.title), { modifiers: ["Alt"] });

  await expect.element(panes.getByText(`Answer 0 for ${threadB.id}.`)).toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${threadA.id}`);
  expect(primaryEditor.element()).toBe(primaryNode);
  // The sidebar marks every thread on screen.
  await expect.element(sidebarRow(threadA.title)).toHaveAttribute("aria-current", "page");
  await expect.element(sidebarRow(threadB.title)).toHaveAttribute("aria-current", "page");
  // The pane list survives a reload.
  expect(localStorage.getItem(STORAGE_KEY)).toContain(threadB.id);

  await panes.getByRole("button", { name: "Make main" }).click();

  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${threadB.id}`),
  );
  await expect.element(panes.getByText(`Answer 0 for ${threadA.id}.`)).toBeVisible();
  await expect.element(panes).toHaveLength(1);
  await expect.element(page.getByText(`Answer 0 for ${threadB.id}.`).first()).toBeVisible();
});

it("restores saved panes on load and drops a pane whose thread is gone", async () => {
  await page.viewport(1440, 900);
  using _split = freshSplitView();
  using _environment = installFakeEnvironment([
    threadA,
    threadB,
    { ...threadWithHistory("split-gone", 1), deleted: true },
  ]);
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      state: {
        panes: [
          {
            id: "pane-gone",
            target: {
              kind: "server",
              threadRef: { environmentId: ENVIRONMENT_ID, threadId: "split-gone" },
            },
          },
          {
            id: "pane-b",
            target: {
              kind: "server",
              threadRef: { environmentId: ENVIRONMENT_ID, threadId: threadB.id },
            },
          },
        ],
      },
      version: 1,
    }),
  );
  await useSplitViewStore.persist.rehydrate();
  const { app } = await renderApp(`/${ENVIRONMENT_ID}/${threadA.id}`);
  await using _app = app;

  await expect.element(panes.getByText(`Answer 0 for ${threadB.id}.`)).toBeVisible();
  await expect.element(panes).toHaveLength(1);
  await vi.waitFor(() => expect(localStorage.getItem(STORAGE_KEY)).not.toContain("split-gone"));
});

it("a draft sent from a pane becomes its thread in the same pane, and the route stays", async () => {
  await page.viewport(1440, 900);
  using _split = freshSplitView();
  using _environment = installFakeEnvironment([threadA, threadB], { acceptCommands: true });
  const { app, router } = await renderApp(`/${ENVIRONMENT_ID}/${threadA.id}`);
  await using _app = app;
  await expect.element(page.getByText(`Answer 0 for ${threadA.id}.`)).toBeVisible();
  await newInSplit();
  const paneEditor = panes.first().getByTestId("composer-editor");
  await expect.element(paneEditor).toBeVisible();
  const paneNode = paneEditor.element();
  const pane = useSplitViewStore.getState().panes[0]!;
  if (pane.target.kind !== "draft") throw new Error("expected a draft pane");
  const threadId = useComposerDraftStore.getState().getDraftSession(pane.target.draftId)!.threadId;

  // A new thread starts with a launch; holding it leaves the server's listing to promote the draft.
  const launches: unknown[] = [];
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, (input: unknown) => {
    launches.push(input);
    return Effect.never;
  });
  await userEvent.click(paneEditor);
  await insertText("hello from the pane");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launches).toHaveLength(1));
  // The app's bootstrap promotes drafts; the test starts that service itself.
  const stopPromotion = subscribeDraftThreadPromotion({
    registry: appAtomRegistry,
    threadShellAtom: environmentThreadShells.quietThreadShellAtom,
    threadRefsAtom: environmentThreadShells.threadRefsAtom,
  });
  using _promotion = { [Symbol.dispose]: stopPromotion };
  // The server lists the new thread, which promotes the draft.
  using _listed = installFakeEnvironment(
    [threadA, threadB, { id: threadId, title: "Pane thread", runs: [], items: [] }],
    { acceptCommands: true },
  );

  await vi.waitFor(
    () =>
      expect(useSplitViewStore.getState().panes).toEqual([
        {
          id: pane.id,
          target: { kind: "server", threadRef: { environmentId: ENVIRONMENT_ID, threadId } },
        },
      ]),
    { timeout: 5_000 },
  );
  await expect.element(panes.getByRole("heading", { name: "Pane thread" })).toBeVisible();
  // The same chat carried the draft into its thread.
  expect(panes.first().getByTestId("composer-editor").element()).toBe(paneNode);
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${threadA.id}`);
});
