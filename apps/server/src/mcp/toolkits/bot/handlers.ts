import { type BotId, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as BotService from "../../../bots/BotService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { BotToolkit } from "./tools.ts";

const failure = (code: "capability_denied" | "invalid_request", message: string) =>
  new OrchestratorMcpFailure({ code, message });

const bytesOf = (text: string) => new TextEncoder().encode(text).byteLength;

/** `bot_memory` for the bot that owns the calling thread; `undefined` when no bot does. */
export const botMemory = Effect.fn("bot_memory")(function* (
  botId: BotId | undefined,
  input: { readonly action: "read" | "replace"; readonly text?: string },
) {
  if (botId === undefined)
    return yield* failure("capability_denied", "bot_memory works only in a bot's thread.");
  const bots = yield* BotService.BotService;
  const fromBotError = Effect.mapError((error: { readonly message: string }) =>
    failure("invalid_request", error.message),
  );
  if (input.action === "read") {
    const { text } = yield* bots.readMemory(botId).pipe(fromBotError);
    return { text, bytes: bytesOf(text) };
  }
  if (input.text === undefined)
    return yield* failure("invalid_request", "`replace` needs `text`: the whole new memory.");
  const { text } = yield* bots.writeMemory(botId, input.text).pipe(fromBotError);
  return { text, bytes: bytesOf(text) };
});

const handlers = {
  bot_memory: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const shell =
        scope.thread === undefined
          ? null
          : yield* threads.getThreadShell(scope.thread.threadId).pipe(Effect.mapError(unavailable));
      return yield* botMemory(shell?.lineage.botId, input);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof BotToolkit.tools>;

export const layer = McpToolAccess.toLayer(BotToolkit, handlers);
