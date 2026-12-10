import { T, useGT } from "gt-react";

import { useClientSettings } from "../../hooks/useSettings";
import { setMcpSignInNoticeHidden } from "../chat/hiddenMcpSignIns";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function HiddenMcpSignInNoticesRow() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const hiddenServers = useClientSettings((settings) => settings.hiddenMcpSignInServers);
  return (
    <SettingsRow
      {...setting("hidden-mcp-sign-in-notices")}
      devicePreference
      description={gt`MCP servers whose sign-in notices this device hides. Hiding a notice does not change the server.`}
    >
      {hiddenServers.length === 0 ? (
        <p className="pb-2 text-xs text-muted-foreground">
          <T>No hidden notices.</T>
        </p>
      ) : (
        <ul className="flex flex-col gap-1 pb-2" aria-label={gt`Hidden sign-in notices`}>
          {hiddenServers.map((server) => (
            <li key={server} className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate font-mono text-xs">{server}</span>
              <Button
                size="xs"
                variant="outline"
                aria-label={gt`Show sign-in notices for ${{ server }} again`}
                onClick={() => void setMcpSignInNoticeHidden(server, false)}
              >
                <T>Show again</T>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </SettingsRow>
  );
}
