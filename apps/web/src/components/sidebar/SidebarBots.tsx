import { useAtomValue } from "@effect/atom-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { CommandId, type Bot, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { PlusIcon, Settings2Icon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { randomUUID } from "~/lib/utils";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { useBots } from "~/state/bots";
import { useProjects } from "~/state/entities";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { BotAvatar } from "../bots/BotAvatar";
import { scheduledTaskDefaultModel } from "../settings/scheduledTasksSettings.logic";
import { SidebarMenuButton, useSidebarMobile } from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** The Bots view of the sidebar: each bot opens its home chat, made on first open. */
export function SidebarBots({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const bots = useBots(environmentId);
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && project.archivedAt == null,
  );
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const ensureHomeThread = useAtomCommand(serverEnvironment.ensureBotHomeThread, {
    reportFailure: false,
  });
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [opening, setOpening] = useState<Bot["id"] | null>(null);

  const openHomeChat = async (bot: Bot) => {
    if (opening !== null) return;
    // A new home chat starts on the app's default model for the bot's home project.
    const project =
      projects.find((candidate) => candidate.id === bot.homeProjectId) ?? projects[0] ?? null;
    const modelSelection = scheduledTaskDefaultModel(
      settings,
      project,
      providerInstanceEntriesFor(providers, settings, project?.id ?? null),
    );
    if (modelSelection === null) {
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: gt`Could not open @${{ slug: bot.slug }}`,
          description: gt`Set up a provider first: the home chat needs a model.`,
        }),
      );
      return;
    }
    setOpening(bot.id);
    const result = await ensureHomeThread({
      environmentId,
      input: {
        id: bot.id,
        commandId: CommandId.make(randomUUID()),
        // Only a new home chat reads it; an existing one keeps its own model.
        modelSelection,
      },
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
          <T>No bots yet. A bot is a named agent with a role and its own memory.</T>
        </p>
      ) : null}
      <SidebarMenuButton
        size="sm"
        className="text-muted-foreground"
        render={<Link to="/settings/bots" />}
      >
        {bots.length === 0 ? <PlusIcon className="size-4" /> : <Settings2Icon className="size-4" />}
        {bots.length === 0 ? <T>Create a bot</T> : <T>Manage bots</T>}
      </SidebarMenuButton>
    </div>
  );
}
