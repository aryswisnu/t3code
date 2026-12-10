import { NonNegativeInt } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as EffectAcpSchema from "effect-acp/compat";

// Qwen Code 0.29 sends each model reply's counters as an empty agent_message_chunk whose
// `_meta.usage` has the ACP Usage fields; its PromptResponse has no usage.
const QwenReplyUsageMeta = Schema.Struct({
  usage: Schema.Struct({
    inputTokens: NonNegativeInt,
    outputTokens: NonNegativeInt,
    totalTokens: NonNegativeInt,
    thoughtTokens: Schema.optionalKey(NonNegativeInt),
    cachedReadTokens: Schema.optionalKey(NonNegativeInt),
  }),
  parentToolCallId: Schema.optional(Schema.Unknown),
});
const decodeReplyUsageMeta = Schema.decodeUnknownOption(QwenReplyUsageMeta);

/** Main-agent usage of one Qwen Code model reply. Subagent replies carry `parentToolCallId`. */
export function extractQwenReplyUsage(
  notification: EffectAcpSchema.SessionNotification,
): EffectAcpSchema.Usage | undefined {
  const update = notification.update;
  if (update.sessionUpdate !== "agent_message_chunk") return undefined;
  const meta = Option.getOrUndefined(decodeReplyUsageMeta(update._meta));
  if (meta === undefined || meta.parentToolCallId !== undefined) return undefined;
  return meta.usage;
}
