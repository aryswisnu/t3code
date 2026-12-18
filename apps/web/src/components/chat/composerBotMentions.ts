import type { Bot, BotSlug } from "@t3tools/contracts";

import type { ComposerCommandItem } from "./ComposerCommandMenu";

type ComposerBotItem = Extract<ComposerCommandItem, { type: "bot" }>;
type MentionableBot = Pick<Bot, "id" | "slug" | "name" | "avatar" | "color">;

/** Bots whose slug or name starts with the `@` query, or contains it when nothing starts with it. */
export function matchComposerBotItems(
  bots: ReadonlyArray<MentionableBot>,
  query: string,
): ComposerBotItem[] {
  const needle = query.trim().toLowerCase();
  const startsWith = (bot: MentionableBot) =>
    bot.slug.startsWith(needle) || bot.name.toLowerCase().startsWith(needle);
  const contains = (bot: MentionableBot) =>
    bot.slug.includes(needle) || bot.name.toLowerCase().includes(needle);
  return [
    ...bots.filter(startsWith),
    ...bots.filter((bot) => !startsWith(bot) && contains(bot)),
  ].map((bot) => ({
    id: `bot:${bot.id}`,
    type: "bot",
    slug: bot.slug,
    avatar: bot.avatar,
    color: bot.color,
    label: `@${bot.slug}`,
    description: bot.name,
  }));
}

/**
 * A prompt that starts with `@slug` of a known bot, then the task: the bot runs the task. Only a
 * leading mention counts, so `@slug` later in a message is plain text.
 */
export function parseLeadingBotMention(
  prompt: string,
  bots: ReadonlyArray<Pick<Bot, "slug">>,
): { readonly slug: BotSlug; readonly text: string } | null {
  const match = /^\s*@([a-z0-9-]+)(?:\s+([\s\S]*))?$/u.exec(prompt);
  if (match === null) return null;
  const bot = bots.find((candidate) => candidate.slug === match[1]);
  const text = match[2]?.trim() ?? "";
  return bot === undefined || text === "" ? null : { slug: bot.slug, text };
}
