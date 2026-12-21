import type { DesktopUpdateState } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { APP_VERSION } from "~/branding";
import { render, stubGlobal } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarUtilityMenu } from "./SidebarChrome";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import type { UpdateEverythingRow } from "./updateEverything.logic";

const mocks = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    version: 0,
    isElectron: true,
    update: null as DesktopUpdateState | null,
    hasUpdates: false,
    rows: [] as ReadonlyArray<UpdateEverythingRow>,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    notify: () => {
      mocks.version += 1;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("../../state/desktopUpdate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/desktopUpdate")>()),
  useDesktopUpdateState: (await import("react")).useSyncExternalStore.bind(
    null,
    mocks.subscribe,
    () => mocks.update,
  ),
}));
vi.mock("../../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../env")>()),
  get isElectron() {
    return mocks.isElectron;
  },
}));
vi.mock("./useUpdateEverything", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useUpdateEverything: () => {
      useSyncExternalStore(mocks.subscribe, () => mocks.version);
      return {
        hasUpdates: mocks.hasUpdates,
        summary: "Update everything",
        version: null,
        providerCount: 0,
        rows: mocks.rows,
        machines: [],
        restarts: [],
      };
    },
  };
});

function nightlyUpdate(releaseNotes: DesktopUpdateState["releaseNotes"]): DesktopUpdateState {
  return {
    enabled: true,
    status: "available",
    channel: "nightly",
    currentVersion: "0.0.50-nightly.1",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: "0.0.50-nightly.2",
    downloadedVersion: null,
    releaseNotes,
    omittedReleaseCount: 0,
    downloadPercent: null,
    checkedAt: null,
    message: null,
    errorContext: null,
    canRetry: false,
  };
}

function setup(
  update: DesktopUpdateState | null,
  {
    isElectron = true,
    hasUpdates = false,
    rows = [],
  }: {
    isElectron?: boolean;
    hasUpdates?: boolean;
    rows?: ReadonlyArray<UpdateEverythingRow>;
  } = {},
) {
  mocks.isElectron = isElectron;
  mocks.update = update;
  mocks.hasUpdates = hasUpdates;
  mocks.rows = rows;
}

describe("SidebarUpdatePill update everything", () => {
  it("checks this app too when it has no update on offer", async () => {
    const upToDate: DesktopUpdateState = {
      ...nightlyUpdate([]),
      status: "up-to-date",
      availableVersion: null,
    };
    const checkForUpdate = vi.fn(async () => ({ checked: true, state: upToDate }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(upToDate, { hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).toHaveBeenCalledOnce();
  });

  it("avoids an empty 0-machine table and disables Update when only skipped machines remain", async () => {
    setup(null, {
      hasUpdates: true,
      rows: [
        {
          environmentId: null,
          label: "Remote box",
          app: null,
          skipped: "not connected",
          providers: [],
        },
      ],
    });
    await using screen = await render(<SidebarUpdatePill />);
    await userEvent.click(screen.getByRole("button", { name: "Update everything" }));

    await expect.element(page.getByText("Nothing to update")).toBeVisible();
    await expect.element(page.getByText("1 skipped")).toBeVisible();
    await expect.element(page.getByText("Update 0 machines?")).not.toBeInTheDocument();
    await expect.element(page.getByRole("table")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Update", exact: true })).toBeDisabled();
  });

  it("still surfaces the update button for remote or provider updates when desktop updates are disabled", async () => {
    const disabled: DesktopUpdateState = {
      ...nightlyUpdate([]),
      enabled: false,
      status: "disabled",
      availableVersion: null,
      message: "Automatic updates on Linux require the AppImage or the .deb package.",
    };
    const checkForUpdate = vi.fn(async () => ({ checked: false, state: disabled }));
    using _bridge = stubGlobal("desktopBridge", { checkForUpdate });
    setup(disabled, { isElectron: true, hasUpdates: true });
    await using screen = await render(<SidebarUpdatePill />);

    const button = screen.getByRole("button", { name: "Update everything" });
    await expect.element(button).toBeVisible();
    await userEvent.click(button);

    await expect.element(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(checkForUpdate).not.toHaveBeenCalled();
  });
});

const renderUtilityMenu = (path: string) =>
  render(
    <SidebarProvider className="w-64">
      <SidebarUtilityMenu />
    </SidebarProvider>,
    { router: path },
  );

const box = (element: Element) => element.getBoundingClientRect();

describe("SidebarUtilityMenu app version", () => {
  it("sits at the row's right edge when there is no update", async () => {
    setup(null, { isElectron: false });
    await using screen = await renderUtilityMenu("/");
    await expect.element(page.getByText(APP_VERSION, { exact: true })).toBeVisible();
    const version = screen.container.querySelector("[data-app-version]")!;
    expect(Math.round(box(version).right)).toBe(Math.round(box(version.parentElement!).right));
  });

  it("keeps the update button right after it, at the row's right edge", async () => {
    setup(null, { hasUpdates: true });
    await using screen = await renderUtilityMenu("/");
    const update = page.getByRole("button", { name: "Update everything" });
    await expect.element(update).toBeVisible();
    const version = screen.container.querySelector("[data-app-version]")!;
    const updateItem = update.element().closest("li")!;
    const row = version.parentElement!;
    expect(version.nextElementSibling).toBe(updateItem);
    // Only the menu's own gap between them: the free space is not split by two auto margins.
    const gap = Number.parseFloat(getComputedStyle(row).columnGap);
    expect(Math.round(box(updateItem).left - box(version).right)).toBe(Math.round(gap));
    expect(Math.round(box(updateItem).right)).toBe(Math.round(box(row).right));
  });

  it("shows beside Back on a utility page", async () => {
    setup(null, { isElectron: false });
    await using screen = await renderUtilityMenu("/pull-requests");
    const back = page.getByRole("button", { name: "Back" });
    await expect.element(back).toBeVisible();
    const version = screen.container.querySelector("[data-app-version]")!;
    expect(version.textContent).toBe(APP_VERSION);
    expect(Math.round(box(version).right)).toBe(Math.round(box(version.parentElement!).right));
    expect(box(back.element()).right).toBeLessThanOrEqual(box(version).left);
  });
});
