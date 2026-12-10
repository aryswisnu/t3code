import { createMemoryHistory } from "@tanstack/react-router";
import { ProviderInstanceId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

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

const CLAUDE = ProviderInstanceId.make("claudeAgent");
const compactButton = () => page.getByRole("button", { name: "Compact context", exact: true });
const dispatchedMessages = () =>
  dispatchedCommands().flatMap((command) =>
    command.type === "message.dispatch" ? [{ threadId: command.threadId, text: command.text }] : [],
  );

async function openThread(
  thread: ReturnType<typeof threadWithHistory>,
  options: Parameters<typeof installFakeEnvironment>[1],
) {
  const environment = installFakeEnvironment([thread], options);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  const app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 1 for ${thread.id}.`)).toBeVisible();
  return { environment, app };
}

it("compacts the open thread through the provider's /compact command", async () => {
  const thread = threadWithHistory("thread-compact", 2, {
    instanceId: CLAUDE,
    model: "claude-opus-4-6",
  });
  const { environment, app } = await openThread(thread, {
    acceptCommands: true,
    providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
  });
  using _environment = environment;
  await using _app = app;

  await expect.element(compactButton()).toBeEnabled();
  await compactButton().click();

  await vi.waitFor(() =>
    expect(dispatchedMessages()).toEqual([{ threadId: thread.id, text: "/compact" }]),
  );
});

it("disables the button while a turn runs", async () => {
  const idle = threadWithHistory("thread-busy", 2, {
    instanceId: CLAUDE,
    model: "claude-opus-4-6",
  });
  // Compacting mid-turn would race the provider's own context writes.
  const thread = {
    ...idle,
    runs: idle.runs.map((run, index) =>
      index === idle.runs.length - 1
        ? { ...run, status: "running" as const, completedAt: null }
        : run,
    ),
  };
  const { environment, app } = await openThread(thread, {
    acceptCommands: true,
    providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
  });
  using _environment = environment;
  await using _app = app;

  await expect.element(compactButton()).toBeDisabled();
  expect(dispatchedMessages()).toEqual([]);
});

it("hides the button when the thread's provider cannot compact", async () => {
  // CODEX_PROVIDER advertises no compact slash command.
  const thread = threadWithHistory("thread-codex", 2);
  const { environment, app } = await openThread(thread, {
    acceptCommands: true,
    providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
  });
  using _environment = environment;
  await using _app = app;

  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await expect.element(compactButton()).not.toBeInTheDocument();
});
