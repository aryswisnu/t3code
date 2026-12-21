import * as Schema from "effect/Schema";

import {
  BotId,
  CommandId,
  ForwardCompatibleArray,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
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
  /** The profile's avatar image as a signed relative URL that changes with the file; absent without one. */
  avatarUrl: Schema.optional(TrimmedNonEmptyString),
});
export type Bot = typeof Bot.Type;

export const BotListInput = Schema.Struct({});
export type BotListInput = typeof BotListInput.Type;

export const BotListResult = Schema.Struct({
  bots: ForwardCompatibleArray(Bot),
});
export type BotListResult = typeof BotListResult.Type;

/** A new chat on the bot's Hermes profile in the first project: a new Hermes session. */
export const BotNewChatInput = Schema.Struct({
  id: BotId,
  commandId: CommandId,
});
export type BotNewChatInput = typeof BotNewChatInput.Type;

export const BotChatResult = Schema.Struct({
  threadId: ThreadId,
});
export type BotChatResult = typeof BotChatResult.Type;

export const BOT_SESSIONS_DEFAULT_LIMIT = 50;

export const BotListSessionsInput = Schema.Struct({
  id: BotId,
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(200))),
});
export type BotListSessionsInput = typeof BotListSessionsInput.Type;

/**
 * One conversation in the profile's Hermes history, from any surface (Telegram, the CLI, THOR...),
 * as `hermes sessions list` shows it: a compressed lineage is one session, under its latest id.
 */
export const BotSession = Schema.Struct({
  hermesSessionId: TrimmedNonEmptyString,
  /** The Hermes title, else the first user message; null when the session has neither. */
  title: Schema.NullOr(Schema.String),
  /** Where it was started: `telegram`, `cli`, `desktop`, `acp`... */
  source: Schema.String,
  lastActiveAt: IsoDateTime,
  messageCount: NonNegativeInt,
  /** The THOR chat that continues this session, if one does. */
  threadId: Schema.NullOr(ThreadId),
  /** The bot's main chat, Hermes' "Bot Chat": listed first though Hermes hides it. */
  isMain: Schema.optionalKey(Schema.Boolean),
});
export type BotSession = typeof BotSession.Type;

export const BotListSessionsResult = Schema.Struct({
  sessions: ForwardCompatibleArray(BotSession),
});
export type BotListSessionsResult = typeof BotListSessionsResult.Type;

/** Continues a Hermes session in THOR: the chat bound to it, made with its history when missing. */
export const BotOpenSessionInput = Schema.Struct({
  id: BotId,
  hermesSessionId: TrimmedNonEmptyString,
  commandId: CommandId,
});
export type BotOpenSessionInput = typeof BotOpenSessionInput.Type;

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
