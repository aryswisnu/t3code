import { EnvironmentId, ProviderDriverKind, UsageLimitSourceId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { UsageLimitsPooled } from "../usage/UsageLimitsPooled";
import { SidebarUsageSnippet, SidebarUsageSnippetView } from "./SidebarUsageSnippet";

const state = vi.hoisted(() => ({
  presentations: new Map() as ReadonlyMap<unknown, unknown>,
  navigate: vi.fn(),
}));
vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: () => state.presentations,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => state.navigate,
}));

vi.mock("../ui/sidebar", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../ui/sidebar")>()),
  useSidebarMobile: () => ({ isMobile: false, setOpenMobile: () => {} }),
}));

const now = Date.parse("2026-09-03T12:00:00.000Z");
const checkedAt = "2026-09-03T11:00:00.000Z";

const presentations = (usedByAccount: Record<string, { session: number; weekly: number }>) =>
  new Map([
    [
      EnvironmentId.make("env-a"),
      {
        entry: { target: { label: "Laptop" } },
        connection: { phase: "disconnected" as const },
        serverConfig: {
          providers: [],
          usageLimitSources: [
            {
              id: UsageLimitSourceId.make("hub"),
              kind: "cliproxy" as const,
              label: "hub",
              checkedAt,
              accounts: Object.entries(usedByAccount).map(([id, used]) => ({
                id,
                driver: ProviderDriverKind.make("claudeAgent"),
                usageLimits: {
                  checkedAt,
                  windows: [
                    {
                      id: "five_hour",
                      kind: "session" as const,
                      label: "Session",
                      usedPercent: used.session,
                      windowDurationMins: 5 * 60,
                      resetsAt: "2026-09-03T14:00:00.000Z",
                    },
                    {
                      id: "seven_day",
                      kind: "weekly" as const,
                      label: "Weekly",
                      usedPercent: used.weekly,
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

const twoAccounts = presentations({
  "Arys Wisnu": { session: 12.4, weekly: 21 },
  "AI EdgeProp": { session: 85, weekly: 93 },
});

function percents(element: Element): string[] {
  return [...element.textContent!.matchAll(/(\d+)%/g)].map((match) => match[1]!);
}

describe("SidebarUsageSnippetView", () => {
  it("shows one line per account with that account's own percent left", async () => {
    await using screen = await render(
      <SidebarUsageSnippetView presentations={twoAccounts} now={now} onOpen={() => {}} />,
    );
    const rows = screen.container.querySelectorAll("[data-usage-account]");
    expect(rows).toHaveLength(2);
    const byName = new Map(
      [...rows].map((row) => [row.querySelector("[data-usage-account-name]")!.textContent, row]),
    );
    expect(percents(byName.get("Arys Wisnu")!)).toEqual(["88", "79"]);
    expect(percents(byName.get("AI EdgeProp")!)).toEqual(["15", "7"]);
  });

  it("shows the reset time on the row only for an account under 20% left", async () => {
    await using screen = await render(
      <SidebarUsageSnippetView
        presentations={presentations({
          "Arys Wisnu": { session: 12.4, weekly: 80 },
          "AI EdgeProp": { session: 85, weekly: 30 },
        })}
        now={now}
        onOpen={() => {}}
      />,
    );
    const reset = (name: string) =>
      [...screen.container.querySelectorAll("[data-usage-account]")]
        .find((row) => row.querySelector("[data-usage-account-name]")?.textContent === name)
        ?.querySelector("[data-usage-account-reset]")?.textContent ?? null;
    expect(reset("Arys Wisnu")).toBe(null);
    expect(reset("AI EdgeProp")).toBe("↻ 2h 0m");
  });

  it("agrees with the Limits tab for the same data", async () => {
    await using limits = await render(<UsageLimitsPooled presentations={twoAccounts} now={now} />);
    const tabPercents = new Set(
      [...limits.container.textContent!.matchAll(/(\d+)% left/g)].map((match) => match[1]!),
    );
    await using snippet = await render(
      <SidebarUsageSnippetView presentations={twoAccounts} now={now} onOpen={() => {}} />,
    );
    const snippetPercents = percents(snippet.container);
    expect(snippetPercents).toHaveLength(4);
    expect(new Set(snippetPercents)).toEqual(tabPercents);
  });

  it("renders nothing without limit data", async () => {
    await using screen = await render(
      <SidebarUsageSnippetView presentations={new Map()} now={now} onOpen={() => {}} />,
    );
    expect(screen.container.querySelector("button")).toBeNull();
  });
});

describe("SidebarUsageSnippet", () => {
  it("opens the Usage page on click", async () => {
    state.presentations = twoAccounts;
    state.navigate.mockClear();
    await using screen = await render(<SidebarUsageSnippet />);
    await screen.getByRole("button").click();
    expect(state.navigate).toHaveBeenCalledWith({ to: "/usage" });
  });
});
