import { BOT_MEMORY_MAX_BYTES, type Bot } from "@t3tools/contracts";

/** The persona a bot thread's agent runs with: its role, its memory, and how to keep that memory. */
export function buildBotInstructions(
  bot: Pick<Bot, "name" | "slug" | "role">,
  memoryText: string,
): string {
  const memory = memoryText.trim();
  return [
    `## You are ${bot.name} (@${bot.slug})`,
    "You are a T3 Code bot: a named agent with a role and a memory that lasts across chats.",
    bot.role.trim() === "" ? "" : `### Your role\n\n${bot.role.trim()}`,
    `### Your memory\n\n${memory === "" ? "(empty)" : memory}`,
    [
      "### Keeping your memory",
      `Read and change your memory only with the \`bot_memory\` tool: \`read\` returns it, \`replace\` overwrites all of it (at most ${BOT_MEMORY_MAX_BYTES} bytes).`,
      "Save facts, preferences and decisions that will matter in later chats. Keep it short: merge or drop old entries instead of appending forever.",
      "Never store secrets, credentials or tokens in it.",
    ].join("\n"),
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}

// Codex and Claude take system context; other drivers read the persona in the session's first prompt.
const takesSystemContext = (driver: string) => driver === "codex" || driver === "claudeAgent";

/** The persona to send as system context for this driver, if any. */
export function botSystemInstructions(
  instructions: string | undefined,
  driver: string,
): string | undefined {
  return instructions !== undefined && takesSystemContext(driver) ? instructions : undefined;
}

/** The persona to put before the user's text: only on a fresh native session of a driver without system context. */
export function botInlineNote(input: {
  readonly instructions: string | undefined;
  readonly driver: string;
  readonly nativeThreadHasTurns: boolean;
  readonly slashCommand: boolean;
}): string {
  return input.instructions === undefined ||
    takesSystemContext(input.driver) ||
    input.nativeThreadHasTurns ||
    input.slashCommand
    ? ""
    : input.instructions;
}
