import type { Bot } from "@t3tools/contracts";

import type { ComposerCommandItem } from "./ComposerCommandMenu";

type ComposerBotItem = Extract<ComposerCommandItem, { type: "bot" }>;
type MentionableBot = Pick<Bot, "id" | "slug" | "name" | "avatar" | "color" | "avatarUrl">;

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
    ...(bot.avatarUrl === undefined ? {} : { avatarUrl: bot.avatarUrl }),
    label: `@${bot.slug}`,
    description: bot.name,
  }));
}
