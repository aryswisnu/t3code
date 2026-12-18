import { BOT_MEMORY_MAX_BYTES, BotId, type ScheduledTask } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { botMemoryBytes, botMemoryFits, botSchedules, botSlugFromName } from "./botsSettings.logic";

describe("botSlugFromName", () => {
  it("makes a mention slug the server accepts", () => {
    expect(botSlugFromName("Code Reviewer")).toBe("code-reviewer");
    expect(botSlugFromName("  Release   Bot!! ")).toBe("release-bot");
    expect(botSlugFromName("Café Ünïcode")).toBe("cafe-unicode");
    expect(botSlugFromName("🤖")).toBe("");
    expect(botSlugFromName(`${"a".repeat(39)} tail`)).toBe("a".repeat(39));
  });
});

describe("bot memory size", () => {
  it("counts UTF-8 bytes against the server cap, not characters", () => {
    expect(botMemoryBytes("é")).toBe(2);
    expect(botMemoryFits("a".repeat(BOT_MEMORY_MAX_BYTES))).toBe(true);
    expect(botMemoryFits("é".repeat(BOT_MEMORY_MAX_BYTES / 2 + 1))).toBe(false);
  });
});

describe("botSchedules", () => {
  it("keeps only the tasks that run as the bot", () => {
    const botId = BotId.make("reviewer");
    const tasks = [
      { id: "a", botId },
      { id: "b" },
      { id: "c", botId: BotId.make("other") },
    ] as unknown as ReadonlyArray<ScheduledTask>;
    expect(botSchedules(tasks, botId).map((task) => task.id)).toEqual(["a"]);
  });
});
