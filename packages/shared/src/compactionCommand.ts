/** Native slash commands that compact the context. Qwen Code names its command `compress`. */
export function isCompactionCommandName(name: string): boolean {
  return name === "compact" || name === "compress";
}
