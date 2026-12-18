import * as Schema from "effect/Schema";

import {
  BotId,
  CommandId,
  ForwardCompatibleArray,
  IsoDateTime,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

export const BOT_MEMORY_MAX_BYTES = 16 * 1024;
export const BOT_ROLE_MAX_CHARS = 8_000;

/** What `@slug` mentions name: lowercase letters, digits and inner dashes. */
export const BotSlug = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/),
).annotate({ description: "Lowercase letters, digits and dashes, such as 'release-bot'." });
export type BotSlug = typeof BotSlug.Type;

const BotName = TrimmedNonEmptyString.check(Schema.isMaxLength(80));
const BotAvatar = TrimmedNonEmptyString.check(Schema.isMaxLength(16)).annotate({
  description: "An emoji.",
});
const BotColor = TrimmedNonEmptyString.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/)).annotate({
  description: "A hex color such as #7c3aed.",
});
const BotRole = TrimmedString.check(Schema.isMaxLength(BOT_ROLE_MAX_CHARS));

export const Bot = Schema.Struct({
  id: BotId,
  slug: BotSlug,
  name: BotName,
  avatar: BotAvatar,
  color: BotColor,
  role: BotRole,
  /** The project its home chat runs in. Null: the first project. */
  homeProjectId: Schema.NullOr(ProjectId),
  homeThreadId: Schema.NullOr(ThreadId),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type Bot = typeof Bot.Type;

export const BotListInput = Schema.Struct({});
export type BotListInput = typeof BotListInput.Type;

export const BotListResult = Schema.Struct({
  bots: ForwardCompatibleArray(Bot),
});
export type BotListResult = typeof BotListResult.Type;

export const BotCreateInput = Schema.Struct({
  slug: BotSlug,
  name: BotName,
  avatar: BotAvatar,
  color: BotColor,
  role: BotRole,
  homeProjectId: Schema.optional(Schema.NullOr(ProjectId)),
});
export type BotCreateInput = typeof BotCreateInput.Type;

/** Omitted fields keep their stored values. */
export const BotUpdateInput = Schema.Struct({
  id: BotId,
  slug: Schema.optional(BotSlug),
  name: Schema.optional(BotName),
  avatar: Schema.optional(BotAvatar),
  color: Schema.optional(BotColor),
  role: Schema.optional(BotRole),
  homeProjectId: Schema.optional(Schema.NullOr(ProjectId)),
});
export type BotUpdateInput = typeof BotUpdateInput.Type;

export const BotIdInput = Schema.Struct({ id: BotId });
export type BotIdInput = typeof BotIdInput.Type;

export const BotMutationResult = Schema.Struct({ bot: Bot });
export type BotMutationResult = typeof BotMutationResult.Type;

export const BotDeleteResult = Schema.Struct({ id: BotId });
export type BotDeleteResult = typeof BotDeleteResult.Type;

export const BotMemory = Schema.Struct({
  id: BotId,
  text: Schema.String,
});
export type BotMemory = typeof BotMemory.Type;

export const BotWriteMemoryInput = Schema.Struct({
  id: BotId,
  text: Schema.String,
});
export type BotWriteMemoryInput = typeof BotWriteMemoryInput.Type;

/** Models and modes seed the home chat only when this call creates it. */
export const BotEnsureHomeThreadInput = Schema.Struct({
  id: BotId,
  commandId: CommandId,
  modelSelection: ModelSelection,
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
});
export type BotEnsureHomeThreadInput = typeof BotEnsureHomeThreadInput.Type;

export const BotEnsureHomeThreadResult = Schema.Struct({
  bot: Bot,
  threadId: ThreadId,
  created: Schema.Boolean,
});
export type BotEnsureHomeThreadResult = typeof BotEnsureHomeThreadResult.Type;

/**
 * `@slug task` in a thread: the server posts `text` to the caller thread, then runs the bot as a
 * delegated child there with the caller's project, folder and model. Its result returns to the caller.
 */
export const BotMentionInput = Schema.Struct({
  commandId: CommandId,
  threadId: ThreadId,
  slug: BotSlug,
  text: TrimmedNonEmptyString,
});
export type BotMentionInput = typeof BotMentionInput.Type;

export const BotMentionResult = Schema.Struct({
  botId: BotId,
  childThreadId: ThreadId,
});
export type BotMentionResult = typeof BotMentionResult.Type;

export class BotError extends Schema.TaggedError<BotError>()("BotError", {
  message: Schema.String,
  botId: Schema.optional(BotId),
  cause: Schema.optional(Schema.Defect()),
}) {}
