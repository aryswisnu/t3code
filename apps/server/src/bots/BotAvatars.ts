import type { BotListResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { issueBotAvatarUrl } from "../assets/AssetAccess.ts";
import * as BotService from "./BotService.ts";

/** The bot list with a signed URL for each avatar; a URL that cannot be signed is left out. */
export const listBotsWithAvatarUrls = Effect.fn("BotAvatars.listBotsWithAvatarUrls")(function* () {
  const bots = yield* BotService.BotService;
  const entries = yield* bots.listWithAvatars();
  return {
    bots: yield* Effect.forEach(entries, ({ bot, avatar }) =>
      avatar === null
        ? Effect.succeed(bot)
        : issueBotAvatarUrl({
            botId: bot.id,
            avatarVersion: avatar.version,
            fileName: avatar.fileName,
          }).pipe(
            Effect.map((avatarUrl) => ({ ...bot, avatarUrl })),
            Effect.tapError((cause) =>
              Effect.logWarning("Failed to sign a bot avatar URL.", { botId: bot.id, cause }),
            ),
            Effect.orElseSucceed(() => bot),
          ),
    ),
  } satisfies BotListResult;
});
