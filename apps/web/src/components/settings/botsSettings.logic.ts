import { BOT_MEMORY_MAX_BYTES, type Bot, type ScheduledTask } from "@t3tools/contracts";

/** Swatches the editor offers; the server takes any #rrggbb. */
export const BOT_COLORS = [
  "#7c3aed",
  "#2563eb",
  "#0891b2",
  "#059669",
  "#ca8a04",
  "#ea580c",
  "#dc2626",
  "#db2777",
] as const;

/** The `@` name a new bot gets from its display name, until the user edits it. */
export function botSlugFromName(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40)
    .replace(/-+$/u, "");
}

export function botMemoryBytes(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function botMemoryFits(text: string): boolean {
  return botMemoryBytes(text) <= BOT_MEMORY_MAX_BYTES;
}

export function botSchedules(
  tasks: ReadonlyArray<ScheduledTask>,
  botId: Bot["id"],
): ReadonlyArray<ScheduledTask> {
  return tasks.filter((task) => task.botId === botId);
}
