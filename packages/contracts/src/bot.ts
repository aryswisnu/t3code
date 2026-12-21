import * as Schema from "effect/Schema";

import {
  BotId,
  CommandId,
  ForwardCompatibleArray,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/** What `@slug` mentions name: lowercase letters, digits and inner dashes. */
export const BotSlug = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/),
).annotate({ description: "Lowercase letters, digits and dashes, such as 'release-bot'." });
export type BotSlug = typeof BotSlug.Type;

const BotName = TrimmedNonEmptyString.check(Schema.isMaxLength(80));
const BotAvatar = TrimmedNonEmptyString.check(Schema.isMaxLength(16)).annotate({
  description: "An emoji or a letter.",
});
const BotColor = TrimmedNonEmptyString.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/)).annotate({
  description: "A hex color such as #7c3aed.",
});

/** A Hermes profile. Its id is the profile name, which is also the Hermes provider's model. */
export const Bot = Schema.Struct({
  id: BotId,
  slug: BotSlug,
  name: BotName,
  avatar: BotAvatar,
  color: BotColor,
  homeThreadId: Schema.NullOr(ThreadId),
});
export type Bot = typeof Bot.Type;

export const BotListInput = Schema.Struct({});
export type BotListInput = typeof BotListInput.Type;

export const BotListResult = Schema.Struct({
  bots: ForwardCompatibleArray(Bot),
});
export type BotListResult = typeof BotListResult.Type;

/** The home chat runs the bot's Hermes profile in the first project. */
export const BotEnsureHomeThreadInput = Schema.Struct({
  id: BotId,
  commandId: CommandId,
});
export type BotEnsureHomeThreadInput = typeof BotEnsureHomeThreadInput.Type;

export const BotEnsureHomeThreadResult = Schema.Struct({
  bot: Bot,
  threadId: ThreadId,
  created: Schema.Boolean,
});
export type BotEnsureHomeThreadResult = typeof BotEnsureHomeThreadResult.Type;

/**
 * `@slug task` in a thread: the server posts `text` to the caller thread, then runs the bot's Hermes
 * profile as a delegated child there with the caller's project and folder. Its result returns to the caller.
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
