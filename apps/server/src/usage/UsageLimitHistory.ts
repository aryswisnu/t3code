import {
  ProviderInstanceId,
  type ServerProvider,
  type UsageLimitHistory as UsageLimitHistoryValue,
  UsageLimitHistorySample,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { accountWeeklyWindow, startsNewLimitWindow } from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

const USAGE_LIMIT_HISTORY_FILE_NAME = "usage-limit-history.json";
export const USAGE_LIMIT_HISTORY_RETENTION_MS = 30 * 24 * 60 * 60_000;
// Limits refresh every five minutes; anything closer is a mid-turn update of the same reading.
export const USAGE_LIMIT_HISTORY_MIN_INTERVAL_MS = 5 * 60_000;

/** Samples per provider instance, oldest first. */
export type UsageLimitHistoryAccounts = Readonly<
  Record<string, ReadonlyArray<UsageLimitHistorySample>>
>;

const HistoryFile = Schema.Struct({
  version: Schema.Literal(1),
  accounts: Schema.Record(ProviderInstanceId, Schema.Array(UsageLimitHistorySample)),
});
const decodeHistoryFile = Schema.decodeUnknownEffect(Schema.fromJsonString(HistoryFile));
const encodeHistoryFile = Schema.encodeEffect(Schema.fromJsonString(HistoryFile));

function weeklySample(provider: ServerProvider, now: number): UsageLimitHistorySample | undefined {
  const window = accountWeeklyWindow(provider.usageLimits?.windows ?? []);
  if (window === undefined) return undefined;
  const resetsAt = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
  return {
    at: now,
    usedPercent: window.usedPercent,
    ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
  };
}

/**
 * Adds each provider's weekly reading when it moved since the last kept one, and drops readings
 * past retention. Returns `accounts` itself when nothing changed, so callers skip the write.
 */
export function recordUsageLimitSamples(
  accounts: UsageLimitHistoryAccounts,
  providers: ReadonlyArray<ServerProvider>,
  now: number,
): UsageLimitHistoryAccounts {
  const cutoff = now - USAGE_LIMIT_HISTORY_RETENTION_MS;
  let changed = false;
  const next: Record<string, ReadonlyArray<UsageLimitHistorySample>> = {};
  for (const [instanceId, samples] of Object.entries(accounts)) {
    const kept = samples.filter((sample) => sample.at >= cutoff);
    if (kept.length !== samples.length) changed = true;
    if (kept.length > 0) next[instanceId] = kept;
  }
  for (const provider of providers) {
    const sample = weeklySample(provider, now);
    if (sample === undefined) continue;
    const samples = next[provider.instanceId] ?? [];
    const last = samples.at(-1);
    const moved =
      last === undefined ||
      (now - last.at >= USAGE_LIMIT_HISTORY_MIN_INTERVAL_MS &&
        (last.usedPercent !== sample.usedPercent || startsNewLimitWindow(last, sample)));
    if (!moved) continue;
    next[provider.instanceId] = [...samples, sample];
    changed = true;
  }
  return changed ? next : accounts;
}

export class UsageLimitHistory extends Context.Service<
  UsageLimitHistory,
  { readonly read: Effect.Effect<UsageLimitHistoryValue> }
>()("t3/usage/UsageLimitHistory") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const filePath = path.join(config.stateDir, USAGE_LIMIT_HISTORY_FILE_NAME);

  const stored = yield* fileSystem.readFileString(filePath).pipe(
    Effect.flatMap(decodeHistoryFile),
    Effect.map((file) => file.accounts),
    Effect.orElseSucceed((): UsageLimitHistoryAccounts => ({})),
  );
  const accountsRef = yield* Ref.make<UsageLimitHistoryAccounts>(stored);

  const record = Effect.fnUntraced(function* (providers: ReadonlyArray<ServerProvider>) {
    const now = yield* Clock.currentTimeMillis;
    const accounts = yield* Ref.get(accountsRef);
    const next = recordUsageLimitSamples(accounts, providers, now);
    if (next === accounts) return;
    yield* Ref.set(accountsRef, next);
    yield* encodeHistoryFile({ version: 1, accounts: next }).pipe(
      Effect.flatMap((contents) => writeFileStringAtomically({ filePath, contents })),
      Effect.ignoreCause({ log: true }),
    );
  });

  yield* Stream.runForEach(providerRegistry.streamChanges, record).pipe(
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );

  return {
    read: Ref.get(accountsRef).pipe(
      Effect.map((accounts) => ({
        accounts: Object.entries(accounts).map(([instanceId, samples]) => ({
          instanceId: instanceId as ProviderInstanceId,
          samples,
        })),
      })),
    ),
  } satisfies UsageLimitHistory["Service"];
});

export const layer = Layer.effect(UsageLimitHistory, make);
