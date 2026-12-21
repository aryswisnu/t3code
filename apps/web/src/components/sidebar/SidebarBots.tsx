import { useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { CommandId, type Bot, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { randomUUID } from "~/lib/utils";
import { useBots } from "~/state/bots";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { BotAvatar } from "../bots/BotAvatar";
import { SidebarMenuButton, useSidebarMobile } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** The Bots view of the sidebar: each Hermes profile opens its home chat, made on first open. */
export function SidebarBots({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const bots = useBots(environmentId);
  const ensureHomeThread = useAtomCommand(serverEnvironment.ensureBotHomeThread, {
    reportFailure: false,
  });
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [opening, setOpening] = useState<Bot["id"] | null>(null);

  const openHomeChat = async (bot: Bot) => {
    if (opening !== null) return;
    setOpening(bot.id);
    const result = await ensureHomeThread({
      environmentId,
      input: { id: bot.id, commandId: CommandId.make(randomUUID()) },
    });
    setOpening(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not open @${{ slug: bot.slug }}`,
            description: error instanceof Error ? error.message : String(error),
          }),
        );
      }
      return;
    }
    if (isMobile) setOpenMobile(false);
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, result.value.threadId)),
    });
  };

  return (
    <div className="flex flex-col gap-px">
      <ul aria-label={gt`Bots`} className="flex flex-col gap-px">
        {bots.map((bot) => (
          <li key={bot.id}>
            <SidebarMenuButton disabled={opening === bot.id} onClick={() => void openHomeChat(bot)}>
              <BotAvatar avatar={bot.avatar} color={bot.color} />
              <span className="min-w-0 truncate">{bot.name}</span>
              <span className="ms-auto shrink-0 text-muted-foreground text-xs">@{bot.slug}</span>
            </SidebarMenuButton>
          </li>
        ))}
      </ul>
      {bots.length === 0 ? (
        <p className="px-2 py-3 text-muted-foreground text-xs">
          <T>
            No bots yet. Bots are your Hermes profiles: run <Var>hermes profile create</Var> to add
            one.
          </T>
        </p>
      ) : null}
    </div>
  );
}
