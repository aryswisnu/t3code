import { EnvironmentId, ProviderDriverKind, UsageLimitSourceId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const now = Date.parse("2026-09-03T12:00:00.000Z");
const checkedAt = "2026-09-03T11:00:00.000Z";

const presentations = (usedByAccount: Record<string, number>) =>
  new Map([
    [
      EnvironmentId.make("env-a"),
      {
        entry: { target: { label: "Laptop" } },
        serverConfig: {
          providers: [],
          usageLimitSources: [
            {
              id: UsageLimitSourceId.make("hub"),
              kind: "cliproxy" as const,
              label: "hub",
              checkedAt,
              accounts: Object.entries(usedByAccount).map(([id, usedPercent]) => ({
                id,
                driver: ProviderDriverKind.make("claudeAgent"),
                usageLimits: {
                  checkedAt,
                  windows: [
                    {
                      id: "seven_day",
                      kind: "weekly" as const,
                      label: "Weekly",
                      usedPercent,
                      windowDurationMins: 7 * 24 * 60,
                      resetsAt: "2026-09-06T12:00:00.000Z",
                    },
                  ],
                },
              })),
            },
          ],
        },
      },
    ],
  ]);

it("shows each pooled account's own percent instead of the combined one", async () => {
  await using screen = await render(
    <UsageLimitsPooled
      presentations={presentations({ "Arys Wisnu": 21, "AI EdgeProp": 79 })}
      now={now}
    />,
  );
  await expect.element(screen.getByText("Weekly", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("79% left", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("21% left", { exact: true })).toBeVisible();
  expect(screen.getByText("50%", { exact: true }).elements()).toHaveLength(0);
  expect(screen.getByText(/↻ \+/).elements()).toHaveLength(0);
});

it("keeps the single-account headline", async () => {
  await using screen = await render(
    <UsageLimitsPooled presentations={presentations({ "Arys Wisnu": 21 })} now={now} />,
  );
  await expect.element(screen.getByText("79%", { exact: true }).first()).toBeVisible();
  await expect.element(screen.getByText("left", { exact: true })).toBeVisible();
  expect(screen.getByText("79% left", { exact: true }).elements()).toHaveLength(0);
});
