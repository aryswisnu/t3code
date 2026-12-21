import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { ComposerBotModelLock } from "./ComposerBotModelLock";
import { ProviderModelPicker } from "./ProviderModelPicker";

const codex = ProviderInstanceId.make("codex");
const hermes = ProviderInstanceId.make("hermes");

const provider = (overrides: Partial<ServerProvider>): ServerProvider => ({
  instanceId: codex,
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  ...overrides,
});

const providers = [
  provider({}),
  provider({
    instanceId: hermes,
    driver: ProviderDriverKind.make("hermes"),
    displayName: "Hermes",
    hiddenFromModelPickers: true,
    models: [
      { slug: "default", name: "Hermes", isCustom: false, capabilities: null },
      { slug: "cto", name: "CTO Assistant", isCustom: false, capabilities: null },
    ],
  }),
];

it("offers no Hermes provider or profile in a normal thread's model picker", async () => {
  await using _screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={codex}
      model="gpt"
      lockedProvider={null}
      instanceEntries={deriveProviderInstanceEntries(providers)}
      modelOptionsByInstance={
        new Map([
          [codex, [{ slug: "gpt", name: "GPT model" }]],
          [
            hermes,
            [
              { slug: "default", name: "Hermes" },
              { slug: "cto", name: "CTO Assistant" },
            ],
          ],
        ])
      }
      triggerAriaLabel="Choose model"
      onInstanceModelChange={() => {}}
    />,
  );
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("option", { name: /GPT model/ })).toBeVisible();
  // Neither the provider rail nor the list names Hermes or its profiles.
  expect(document.body.textContent).not.toContain("CTO Assistant");
  expect(document.body.textContent).not.toContain("Hermes");
  await page.getByPlaceholder("Search models...").fill("CTO");
  await expect.element(page.getByRole("option", { name: /CTO Assistant/ })).not.toBeInTheDocument();
});

it("shows only the bot, locked, in a bot chat", async () => {
  await using screen = await render(
    <ComposerBotModelLock
      bot={{ name: "CTO Assistant", avatar: "C", color: "#6d28d9" }}
      size="sm"
    />,
  );
  const lock = screen.getByRole("button", { name: /CTO Assistant/ });
  await expect.element(lock).toBeDisabled();
  await expect.element(lock).toHaveTextContent("CCTO Assistant");
  await expect.element(lock).not.toHaveAttribute("aria-haspopup");
});
