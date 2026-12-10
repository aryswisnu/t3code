import { ProviderDriverKind } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { UsageLimitHistoryFrame, UsageLimitHistoryRow } from "./UsageLimitHistory";

const days = Array.from({ length: 14 }, (_, index) =>
  new Date(Date.UTC(2026, 10, 27 + index)).toISOString().slice(0, 10),
);

function History({ burn }: { readonly burn: ReadonlyArray<number | null> }) {
  return (
    <UsageLimitHistoryFrame days={days}>
      <UsageLimitHistoryRow
        name="AI EdgeProp Claude"
        driver={ProviderDriverKind.make("claudeAgent")}
        burn={burn}
        resetsAt="2026-12-12T10:00:00.000Z"
        days={days}
      />
    </UsageLimitHistoryFrame>
  );
}

it("shows today's share of the weekly limit and one bar per day", async () => {
  const burn = [null, null, ...Array.from({ length: 11 }, () => 6), 9];
  await using screen = await render(<History burn={burn} />);
  const section = screen.getByTestId("usage-limit-history");
  await expect.element(section.getByText("Weekly limit used per day")).toBeVisible();
  await expect.element(section.getByText("AI EdgeProp Claude")).toBeVisible();
  await expect.element(section.getByText("9% today", { exact: true })).toBeVisible();
  await expect.element(section.getByText(/^Resets /)).toBeVisible();
  expect(section.getByRole("img", { name: /% of the weekly limit$/ }).elements()).toHaveLength(12);
  expect(section.getByRole("img", { name: /: no readings$/ }).elements()).toHaveLength(2);
});

it("warns when today spends faster than an even weekly pace", async () => {
  await using screen = await render(
    <History burn={[...Array.from({ length: 13 }, () => 5), 22]} />,
  );
  const today = screen.getByText("22% today", { exact: true });
  await expect.element(today).toHaveClass(/text-warning-foreground/);
  await using calm = await render(<History burn={Array.from({ length: 14 }, () => 5)} />);
  await expect
    .element(calm.getByText("5% today", { exact: true }))
    .not.toHaveClass(/text-warning-foreground/);
});
