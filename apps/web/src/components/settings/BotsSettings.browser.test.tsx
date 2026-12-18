import {
  BotId,
  BotSlug,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  type Bot,
  type ScheduledTask,
} from "@t3tools/contracts";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { BotMemoryEditor, BotsSettingsView } from "./BotsSettings";

const environmentId = EnvironmentId.make("laptop");
const projectId = ProjectId.make("project");
const reviewer: Bot = {
  id: BotId.make("bot-reviewer"),
  slug: BotSlug.make("reviewer"),
  name: "Code Reviewer",
  avatar: "🦉",
  color: "#2563eb",
  role: "You review pull requests.",
  homeProjectId: null,
  homeThreadId: null,
  createdAt: "2026-12-19T00:00:00.000Z",
  updatedAt: "2026-12-19T00:00:00.000Z",
};
const nightly = {
  id: ScheduledTaskId.make("nightly"),
  title: "Nightly review",
  prompt: "Review the open pull requests",
  botId: reviewer.id,
  projectId,
  threadId: null,
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
} as unknown as ScheduledTask;

const projects = [{ id: projectId, title: "Website", archivedAt: null }];

function Page(props: {
  readonly bots: ReadonlyArray<Bot>;
  readonly onSave?: ComponentProps<typeof BotsSettingsView>["onSave"];
  readonly onSaveMemory?: (text: string) => Promise<boolean>;
}) {
  return (
    <BotsSettingsView
      environmentId={environmentId}
      bots={props.bots}
      error={null}
      tasks={[nightly]}
      projects={projects}
      canOperate
      onSave={props.onSave ?? (async () => true)}
      onDelete={() => {}}
      renderMemory={(bot, onClose) => (
        <BotMemoryEditor
          bot={bot}
          text="Prefers small diffs."
          error={null}
          canOperate
          onSave={props.onSaveMemory ?? (async () => true)}
          onClose={onClose}
        />
      )}
    />
  );
}

describe("BotsSettings", () => {
  it("creates a bot with a slug made from its name and the chosen home project", async () => {
    const onSave = vi.fn(async () => true);
    await using screen = await render(<Page bots={[]} onSave={onSave} />);
    await expect.element(screen.getByText("No bots yet")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "New bot" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "Release Helper");
    await expect
      .element(page.getByRole("textbox", { name: "Mention name" }))
      .toHaveValue("release-helper");
    await userEvent.fill(page.getByRole("textbox", { name: "Role" }), "You cut releases.");
    await userEvent.click(page.getByRole("radio", { name: "#059669" }));
    await userEvent.click(page.getByRole("combobox", { name: "Home project" }));
    await userEvent.click(page.getByRole("option", { name: "Website" }));
    await userEvent.click(page.getByRole("button", { name: "Create bot" }));
    await vi.waitFor(() =>
      expect(onSave).toHaveBeenCalledExactlyOnceWith(null, {
        name: "Release Helper",
        slug: "release-helper",
        avatar: "🤖",
        color: "#059669",
        role: "You cut releases.",
        homeProjectId: projectId,
      }),
    );
  });

  it("edits a bot's role, keeping its slug, and lists its schedules", async () => {
    const onSave = vi.fn(async () => true);
    await using screen = await render(<Page bots={[reviewer]} onSave={onSave} />);
    await expect.element(screen.getByText("@reviewer")).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Nightly review" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Actions for @reviewer" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Edit" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "Senior Reviewer");
    await userEvent.fill(page.getByRole("textbox", { name: "Role" }), "Review for security.");
    await userEvent.click(page.getByRole("button", { name: "Save bot" }));
    await vi.waitFor(() =>
      expect(onSave).toHaveBeenCalledExactlyOnceWith(reviewer, {
        name: "Senior Reviewer",
        slug: "reviewer",
        avatar: "🦉",
        color: "#2563eb",
        role: "Review for security.",
        homeProjectId: null,
      }),
    );
  });

  it("refuses to save memory over the 16 KB cap", async () => {
    const onSaveMemory = vi.fn(async () => true);
    await using screen = await render(<Page bots={[reviewer]} onSaveMemory={onSaveMemory} />);
    await userEvent.click(screen.getByRole("button", { name: "Actions for @reviewer" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Memory" }));
    const memory = page.getByRole("textbox", { name: "Memory" });
    await expect.element(memory).toHaveValue("Prefers small diffs.");
    await userEvent.fill(memory, "x".repeat(16 * 1024 + 1));
    await expect.element(page.getByText("16.0 of 16 KB")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Save memory" })).toBeDisabled();
    await userEvent.fill(memory, "Prefers small diffs. Uses pnpm.");
    await userEvent.click(page.getByRole("button", { name: "Save memory" }));
    await vi.waitFor(() =>
      expect(onSaveMemory).toHaveBeenCalledExactlyOnceWith("Prefers small diffs. Uses pnpm."),
    );
  });
});
