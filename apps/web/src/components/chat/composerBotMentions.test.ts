import { BotId, BotSlug } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { matchComposerBotItems, parseLeadingBotMention } from "./composerBotMentions";

const bot = (slug: string, name: string) => ({
  id: BotId.make(`bot-${slug}`),
  slug: BotSlug.make(slug),
  name,
  avatar: "🤖",
  color: "#7c3aed",
});
const bots = [bot("reviewer", "Code Reviewer"), bot("release-bot", "Release helper")];

describe("matchComposerBotItems", () => {
  it("lists every bot for a bare @, labeled by slug", () => {
    expect(matchComposerBotItems(bots, "").map((item) => item.label)).toEqual([
      "@reviewer",
      "@release-bot",
    ]);
  });

  it("puts prefix matches on slug or name before inner matches", () => {
    expect(matchComposerBotItems(bots, "re").map((item) => item.slug)).toEqual([
      "reviewer",
      "release-bot",
    ]);
    expect(matchComposerBotItems(bots, "help").map((item) => item.slug)).toEqual(["release-bot"]);
    expect(matchComposerBotItems(bots, "code").map((item) => item.slug)).toEqual(["reviewer"]);
    expect(matchComposerBotItems(bots, "zzz")).toEqual([]);
  });
});

describe("parseLeadingBotMention", () => {
  it("routes a leading mention of a known bot with the rest as the task", () => {
    expect(parseLeadingBotMention("@reviewer check the diff\nthen report", bots)).toEqual({
      slug: "reviewer",
      text: "check the diff\nthen report",
    });
    expect(parseLeadingBotMention("  @release-bot   cut 1.2  ", bots)).toEqual({
      slug: "release-bot",
      text: "cut 1.2",
    });
  });

  it("sends normally when the mention is unknown, not leading, or has no task", () => {
    expect(parseLeadingBotMention("@nobody do it", bots)).toBeNull();
    expect(parseLeadingBotMention("ask @reviewer to check", bots)).toBeNull();
    expect(parseLeadingBotMention("@reviewer", bots)).toBeNull();
    expect(parseLeadingBotMention("@reviewer   ", bots)).toBeNull();
    expect(parseLeadingBotMention("@reviewer's notes", bots)).toBeNull();
    expect(parseLeadingBotMention("@reviewers check", bots)).toBeNull();
  });
});
