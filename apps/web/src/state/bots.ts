import type { Bot, EnvironmentId } from "@t3tools/contracts";

import { useEnvironmentQuery } from "./query";
import { serverEnvironment } from "./server";

const NO_BOTS: ReadonlyArray<Bot> = [];

/** The environment's bots; empty while they load or when no environment is given. */
export function useBots(environmentId: EnvironmentId | null): ReadonlyArray<Bot> {
  const query = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.bots({ environmentId, input: {} }),
  );
  return query.data?.bots ?? NO_BOTS;
}
