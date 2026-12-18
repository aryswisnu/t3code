import { BOT_MEMORY_MAX_BYTES, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as BotService from "../../../bots/BotService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const BotMemoryTool = Tool.make("bot_memory", {
  description: `Read or overwrite your memory as a T3 Code bot; it lasts across chats. \`read\` returns all of it. \`replace\` overwrites all of it with \`text\` (at most ${BOT_MEMORY_MAX_BYTES} bytes), so read first and keep what still matters. Never store secrets. Bot threads only.`,
  parameters: Schema.Struct({
    action: Schema.Literals(["read", "replace"]),
    text: Schema.optionalKey(
      Schema.String.annotate({
        description: "The whole new memory, Markdown. Required for `replace`.",
      }),
    ),
  }),
  success: Schema.Struct({ text: Schema.String, bytes: Schema.Number }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    BotService.BotService,
  ],
})
  .annotate(Tool.Title, "Bot memory")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.botThreadsOnly);

export const BotToolkit = Toolkit.make(BotMemoryTool);
