import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import type { Bot, EnvironmentId } from "@t3tools/contracts";

import { useEnvironmentQuery } from "./query";
import { serverEnvironment } from "./server";
import { usePreparedConnection } from "./session";

const NO_BOTS: ReadonlyArray<Bot> = [];

/**
 * The environment's bots, with each `avatarUrl` made absolute against the environment's server;
 * empty while they load or when no environment is given.
 */
export function useBots(environmentId: EnvironmentId | null): ReadonlyArray<Bot> {
  const query = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.bots({ environmentId, input: {} }),
  );
  const connection = usePreparedConnection(environmentId);
  const bots = query.data?.bots ?? NO_BOTS;
  const httpBaseUrl = connection._tag === "Some" ? connection.value.httpBaseUrl : null;
  return bots.map(({ avatarUrl, ...bot }) => {
    const url =
      avatarUrl === undefined || httpBaseUrl === null
        ? null
        : resolveAssetUrl(httpBaseUrl, avatarUrl);
    return url === null ? bot : { ...bot, avatarUrl: url };
  });
}
