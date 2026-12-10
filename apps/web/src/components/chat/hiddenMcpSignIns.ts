import type { TimelineEntry } from "../../session-logic";
import { updateClientSettings, getClientSettings } from "../../hooks/useSettings";

export function withoutHiddenMcpSignIns(
  entries: ReadonlyArray<TimelineEntry>,
  hiddenServers: ReadonlyArray<string>,
): ReadonlyArray<TimelineEntry> {
  if (hiddenServers.length === 0) return entries;
  return entries.filter((entry) => {
    if (entry.kind !== "work") return true;
    const notice = entry.entry.structuredPayload;
    return !(
      notice?.type === "system_notice" &&
      notice.mcpSignIn !== undefined &&
      hiddenServers.includes(notice.mcpSignIn.server)
    );
  });
}

export function setMcpSignInNoticeHidden(server: string, hidden: boolean): Promise<void> {
  const current = getClientSettings().hiddenMcpSignInServers;
  const rest = current.filter((name) => name !== server);
  return updateClientSettings({ hiddenMcpSignInServers: hidden ? [...rest, server] : rest });
}
