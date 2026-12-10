import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ProviderModelPicker } from "./ProviderModelPicker";

const personal = ProviderInstanceId.make("claudeAgent");
const edgeprop = ProviderInstanceId.make("claude_edgeprop");
const checkedAt = "2026-12-10T12:00:00.000Z";
const resetsAt = "2999-01-01T00:00:00.000Z";

function claude(
  instanceId: ProviderInstanceId,
  displayName: string,
  sessionUsedPercent: number,
): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          usedPercent: sessionUsedPercent,
          windowDurationMins: 300,
          resetsAt,
        },
      ],
    },
  };
}

function Picker({ personalUsedPercent }: { personalUsedPercent: number }) {
  const [model, setModel] = useState("claude-sonnet");
  return (
    <>
      <output aria-label="Selected">{model}</output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={personal}
        model={model}
        lockedProvider={null}
        instanceEntries={deriveProviderInstanceEntries([
          claude(personal, "Arys Wisnu Claude", personalUsedPercent),
          claude(edgeprop, "AI EdgeProp Claude", 13),
        ])}
        modelOptionsByInstance={
          new Map([
            [personal, [{ slug: "claude-sonnet", name: "Sonnet" }]],
            [edgeprop, [{ slug: "claude-sonnet", name: "Sonnet" }]],
          ])
        }
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(_, selected) => setModel(selected)}
      />
    </>
  );
}

it("suggests the other Claude account when the active one is low, without switching", async () => {
  await using screen = await render(<Picker personalUsedPercent={92} />);
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect
    .poll(() => document.querySelector("[data-model-picker-quota-hint]")?.textContent)
    .toBe("Session 8% left · AI EdgeProp Claude has 87%");
  await expect
    .element(page.getByRole("button", { name: "AI EdgeProp Claude", exact: true }))
    .toHaveAttribute("aria-pressed", "false");

  await page.getByRole("button", { name: "AI EdgeProp Claude has 87%" }).click();
  await expect
    .element(page.getByRole("button", { name: "AI EdgeProp Claude", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect
    .element(screen.getByRole("status", { name: "Selected" }))
    .toHaveTextContent("claude-sonnet");
});

it("stays quiet while the active account has 15% or more left", async () => {
  await using _screen = await render(<Picker personalUsedPercent={85} />);
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByPlaceholder("Search models...")).toBeVisible();
  expect(document.querySelector("[data-model-picker-quota-hint]")).toBeNull();
});
