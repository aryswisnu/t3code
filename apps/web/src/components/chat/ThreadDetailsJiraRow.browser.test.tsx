import type { JiraTicket } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ThreadDetailsJiraRowView } from "./ThreadDetailsJiraRow";

const TICKETS: Record<string, Pick<JiraTicket, "key" | "url" | "summary" | "status">> = {
  "AI-4935": {
    key: "AI-4935",
    url: "https://edgeprop.atlassian.net/browse/AI-4935",
    summary: "Show the Jira ticket in thread details",
    status: { name: "In Progress", category: "indeterminate" },
  },
  "OPS-7": {
    key: "OPS-7",
    url: "https://edgeprop.atlassian.net/browse/OPS-7",
    summary: "Rotate the deploy keys",
    status: { name: "Done", category: "done" },
  },
};

/** Stands in for the thread: a saved key replaces the detected one until it is removed. */
function Thread({ detected, connected }: { detected: string | null; connected: boolean }) {
  const [linked, setLinked] = useState<string | null>(null);
  const key = linked ?? detected;
  return (
    <div className="w-80 rounded-xl bg-popover p-2">
      <ThreadDetailsJiraRowView
        ticket={key === null ? null : (TICKETS[key] ?? null)}
        linked={linked !== null}
        connected={connected}
        onOpen={(event) => event.preventDefault()}
        onAttach={async (next) => {
          setLinked(next);
          return true;
        }}
        onRemove={() => setLinked(null)}
      />
    </div>
  );
}

it("shows the key, summary and status, and opens the ticket's page", async () => {
  const onOpen = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
  await using screen = await render(
    <ThreadDetailsJiraRowView
      ticket={TICKETS["AI-4935"] ?? null}
      linked={false}
      connected
      onOpen={onOpen}
      onAttach={async () => true}
      onRemove={() => {}}
    />,
  );
  const row = screen.getByTestId("thread-details-jira");
  const link = row.getByRole("link", {
    name: "AI-4935 Show the Jira ticket in thread details In Progress",
  });
  await expect.element(link).toHaveAttribute("href", TICKETS["AI-4935"]?.url);
  await expect.element(row.getByText("AI-4935")).toBeVisible();
  await expect.element(row.getByText("Show the Jira ticket in thread details")).toBeVisible();
  await expect.element(row.getByText("In Progress")).toBeVisible();
  await userEvent.click(link);
  expect(onOpen).toHaveBeenCalledWith(expect.anything(), TICKETS["AI-4935"]?.url);
});

it("lets a typed key replace the detected one, and falls back when it is removed", async () => {
  await using screen = await render(<Thread detected="AI-4935" connected />);
  const row = screen.getByTestId("thread-details-jira");
  await userEvent.click(row.getByRole("button", { name: "Change Jira ticket" }));
  await expect.element(page.getByText(/Found in the branch, worktree, or title/)).toBeVisible();
  const input = page.getByLabelText("Jira ticket key");
  await expect.element(input).toHaveValue("AI-4935");

  await userEvent.clear(input);
  await userEvent.type(input, "not a key");
  await userEvent.click(page.getByRole("button", { name: "Save" }));
  await expect.element(page.getByText("Enter a key such as AI-4935.")).toBeVisible();

  await userEvent.clear(input);
  await userEvent.type(input, "ops-7");
  await userEvent.click(page.getByRole("button", { name: "Save" }));
  await expect.element(row.getByText("Rotate the deploy keys")).toBeVisible();
  await expect.element(row.getByText("Done")).toBeVisible();

  await userEvent.click(row.getByRole("button", { name: "Change Jira ticket" }));
  await userEvent.click(page.getByRole("button", { name: "Remove" }));
  await expect.element(row.getByText("Show the Jira ticket in thread details")).toBeVisible();
});

it("offers to attach a ticket when none is found, and says when Jira is not connected", async () => {
  await using screen = await render(<Thread detected={null} connected={false} />);
  const row = screen.getByTestId("thread-details-jira");
  await userEvent.click(row.getByRole("button", { name: "Attach Jira ticket" }));
  await expect.element(page.getByText(/Jira credentials are not set/)).toBeVisible();
  await userEvent.type(page.getByLabelText("Jira ticket key"), "AI-4935");
  await userEvent.click(page.getByRole("button", { name: "Save" }));
  await expect.element(row.getByText("In Progress")).toBeVisible();
});
