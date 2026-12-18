import { describe, expect, it } from "vite-plus/test";

import { botInlineNote, botSystemInstructions, buildBotInstructions } from "./botInstructions.ts";

const persona = buildBotInstructions(
  { name: "Scout", slug: "scout", role: "Research things." },
  "- Likes tables.",
);
const fresh = { nativeThreadHasTurns: false, slashCommand: false };

describe("bot persona routing", () => {
  it("sends the persona as system context to Codex and Claude, never inline", () => {
    for (const driver of ["codex", "claudeAgent"]) {
      expect(botSystemInstructions(persona, driver)).toBe(persona);
      expect(botInlineNote({ instructions: persona, driver, ...fresh })).toBe("");
    }
  });

  it("puts the persona before the first prompt of other drivers only", () => {
    expect(botSystemInstructions(persona, "cursor")).toBeUndefined();
    expect(botInlineNote({ instructions: persona, driver: "cursor", ...fresh })).toBe(persona);
    expect(
      botInlineNote({
        instructions: persona,
        driver: "cursor",
        ...fresh,
        nativeThreadHasTurns: true,
      }),
    ).toBe("");
    expect(
      botInlineNote({ instructions: persona, driver: "cursor", ...fresh, slashCommand: true }),
    ).toBe("");
  });

  it("changes nothing for a thread without a bot", () => {
    for (const driver of ["codex", "claudeAgent", "cursor", "opencode"]) {
      expect(botSystemInstructions(undefined, driver)).toBeUndefined();
      expect(botInlineNote({ instructions: undefined, driver, ...fresh })).toBe("");
    }
  });

  it("includes role and memory, and marks empty memory", () => {
    expect(persona).toContain("@scout");
    expect(persona).toContain("Research things.");
    expect(persona).toContain("- Likes tables.");
    expect(buildBotInstructions({ name: "A", slug: "a", role: "" }, "  ")).toContain("(empty)");
  });
});
