import { BotId, BotSlug } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { matchComposerBotItems } from "./composerBotMentions";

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
