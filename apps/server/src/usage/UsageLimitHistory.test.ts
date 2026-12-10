import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  USAGE_LIMIT_HISTORY_MIN_INTERVAL_MS,
  USAGE_LIMIT_HISTORY_RETENTION_MS,
  UsageLimitHistory,
  layer as usageLimitHistoryLayer,
  recordUsageLimitSamples,
} from "./UsageLimitHistory.ts";

const NOW = Date.parse("2026-12-10T09:00:00.000Z");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function provider(
  instanceId: string,
  usedPercent: number,
  resetsAt = "2026-12-12T10:00:00.109Z",
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    usageLimits: {
      checkedAt: "2026-12-10T09:00:00.000Z",
      windows: [
        { id: "five_hour", kind: "session", label: "Session", usedPercent: 90 },
        { id: "seven_day", kind: "weekly", label: "Weekly", usedPercent, resetsAt },
        { id: "seven_day_fable", kind: "weekly", label: "Weekly · Fable", usedPercent: 3 },
      ],
    },
  } as unknown as ServerProvider;
}

it("records the account-wide weekly window, not the session or a model's", () => {
  const accounts = recordUsageLimitSamples({}, [provider("claudeAgent", 32)], NOW);
  expect(accounts).toEqual({
    claudeAgent: [{ at: NOW, usedPercent: 32, resetsAt: Date.parse("2026-12-12T10:00:00.109Z") }],
  });
});

it("skips a reading that did not move or came before the next refresh", () => {
  const first = recordUsageLimitSamples({}, [provider("codex", 40)], NOW);
  const later = NOW + USAGE_LIMIT_HISTORY_MIN_INTERVAL_MS;
  expect(recordUsageLimitSamples(first, [provider("codex", 40)], later)).toBe(first);
  expect(recordUsageLimitSamples(first, [provider("codex", 45)], later - 1)).toBe(first);
  expect(recordUsageLimitSamples(first, [provider("codex", 45)], later).codex).toHaveLength(2);
});

it("records a new window even when its percent matches the old one", () => {
  const first = recordUsageLimitSamples(
    {},
    [provider("codex", 0, "2026-12-12T10:00:00.000Z")],
    NOW,
  );
  const jittered = recordUsageLimitSamples(
    first,
    [provider("codex", 0, "2026-12-12T10:00:00.900Z")],
    NOW + DAY,
  );
  expect(jittered).toBe(first);
  const renewed = recordUsageLimitSamples(
    first,
    [provider("codex", 0, "2026-12-19T10:00:00.000Z")],
    NOW + DAY,
  );
  expect(renewed.codex).toHaveLength(2);
});

it("keeps only the retention period and drops accounts left empty", () => {
  const old = { at: NOW - USAGE_LIMIT_HISTORY_RETENTION_MS - 1, usedPercent: 10 };
  const edge = { at: NOW - USAGE_LIMIT_HISTORY_RETENTION_MS, usedPercent: 20 };
  const accounts = recordUsageLimitSamples(
    { codex: [old, edge], removed: [old] },
    [provider("codex", 25)],
    NOW,
  );
  expect(accounts).toEqual({
    codex: [edge, { at: NOW, usedPercent: 25, resetsAt: expect.any(Number) }],
  });
  const history = Array.from({ length: 60 }, (_, day) => ({
    at: NOW - (59 - day) * DAY,
    usedPercent: day,
  }));
  const trimmed = recordUsageLimitSamples({ codex: history }, [], NOW);
  expect(trimmed.codex?.length).toBe(31);
  expect(trimmed.codex?.[0]?.at).toBe(NOW - 30 * DAY);
});

it.effect("persists readings across a restart", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-usage-history-" });
    yield* TestClock.setTime(NOW);
    // The stream ends only after the service has recorded and written its last element.
    const readAfterRecording = (providers: ReadonlyArray<ServerProvider>) =>
      Effect.gen(function* () {
        const recorded = yield* Deferred.make<void>();
        const layer = usageLimitHistoryLayer.pipe(
          Layer.provide(
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              streamChanges: Stream.make(providers).pipe(
                Stream.ensuring(Deferred.succeed(recorded, undefined)),
              ),
            }),
          ),
          Layer.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
        );
        return yield* Effect.gen(function* () {
          const history = yield* UsageLimitHistory;
          yield* Deferred.await(recorded);
          return yield* history.read;
        }).pipe(Effect.provide(layer), Effect.scoped);
      });

    const first = yield* readAfterRecording([provider("claudeAgent_edgeprop", 89)]);
    expect(first.accounts).toEqual([
      {
        instanceId: "claudeAgent_edgeprop",
        samples: [{ at: NOW, usedPercent: 89, resetsAt: Date.parse("2026-12-12T10:00:00.109Z") }],
      },
    ]);
    expect(yield* readAfterRecording([])).toEqual(first);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
