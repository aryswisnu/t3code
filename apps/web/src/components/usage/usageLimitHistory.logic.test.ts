import type { UsageLimitHistorySample } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  USAGE_HISTORY_DAYS,
  dailyLimitBurn,
  isHighBurn,
  usageHistoryDays,
} from "./usageLimitHistory.logic";

const RESET = Date.parse("2026-12-12T10:00:00.109Z");

function sample(iso: string, usedPercent: number, resetsAt = RESET): UsageLimitHistorySample {
  return { at: Date.parse(iso), usedPercent, resetsAt };
}

const DAYS = ["2026-12-08", "2026-12-09", "2026-12-10"];

describe("dailyLimitBurn", () => {
  it("counts each rise on the viewer's local day, not the UTC day", () => {
    const samples = [
      sample("2026-12-09T10:00:00.000Z", 20),
      // 17:30 UTC is already Dec 10 in Singapore but still Dec 9 in New York.
      sample("2026-12-09T17:30:00.000Z", 26),
      sample("2026-12-10T12:00:00.000Z", 30),
    ];
    expect(dailyLimitBurn(samples, { days: DAYS, timeZone: "Asia/Singapore" })).toEqual([
      null,
      0,
      10,
    ]);
    expect(dailyLimitBurn(samples, { days: DAYS, timeZone: "America/New_York" })).toEqual([
      null,
      6,
      4,
    ]);
  });

  it("counts a new window's whole percent and ignores small drops within a window", () => {
    const samples = [
      sample("2026-12-08T08:00:00.000Z", 95, RESET - 7 * 86_400_000),
      sample("2026-12-08T09:00:00.000Z", 94, RESET - 7 * 86_400_000 + 900),
      sample("2026-12-09T09:00:00.000Z", 5),
      sample("2026-12-09T10:00:00.000Z", 8),
    ];
    expect(dailyLimitBurn(samples, { days: DAYS, timeZone: "UTC" })).toEqual([0, 8, 0]);
  });

  it("keeps days before the first reading empty rather than zero", () => {
    expect(dailyLimitBurn([], { days: DAYS, timeZone: "UTC" })).toEqual([null, null, null]);
    expect(
      dailyLimitBurn([sample("2026-12-10T01:00:00.000Z", 40)], { days: DAYS, timeZone: "UTC" }),
    ).toEqual([null, null, 0]);
  });

  it("buckets across a daylight saving change by calendar day", () => {
    const samples = [
      sample("2026-03-07T12:00:00.000Z", 10),
      // 04:30 UTC on Mar 8 is 23:30 on Mar 7 in New York (still EST).
      sample("2026-03-08T04:30:00.000Z", 12),
      // 04:30 UTC on Mar 9 is 00:30 on Mar 9 in New York (EDT).
      sample("2026-03-09T04:30:00.000Z", 15),
    ];
    expect(
      dailyLimitBurn(samples, {
        days: ["2026-03-07", "2026-03-08", "2026-03-09"],
        timeZone: "America/New_York",
      }),
    ).toEqual([2, 0, 3]);
  });
});

describe("usageHistoryDays", () => {
  it("ends today and spans the history length", () => {
    const { days } = usageHistoryDays(Date.parse("2026-12-10T12:00:00.000Z"));
    expect(days).toHaveLength(USAGE_HISTORY_DAYS);
    expect(days.at(-1)).toBe(
      new Intl.DateTimeFormat("en-CA").format(Date.parse("2026-12-10T12:00:00.000Z")),
    );
  });
});

it("flags only days above the even weekly pace", () => {
  expect(isHighBurn(14)).toBe(false);
  expect(isHighBurn(15)).toBe(true);
  expect(isHighBurn(null)).toBe(false);
});
