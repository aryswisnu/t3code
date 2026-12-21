import { useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  type Bot,
  type BotChatResult,
  type BotSession,
  type EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { cn, randomUUID } from "~/lib/utils";
import { useBots } from "~/state/bots";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { BotAvatar } from "../bots/BotAvatar";
import {
  SidebarMenuButton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebarMobile,
} from "../ui/sidebar";
import { stackedThreadToast, toastManager } from "../ui/toast";

// Names of the surfaces Hermes records; product names stay English.
const SOURCE_NAMES: Readonly<Record<string, string>> = {
  telegram: "Telegram",
  discord: "Discord",
  slack: "Slack",
  whatsapp: "WhatsApp",
  signal: "Signal",
  cli: "CLI",
  tui: "TUI",
  acp: "THOR",
  api_server: "API",
};

function SessionSource({ source }: { readonly source: string }) {
  const gt = useGT();
  if (source === "desktop") return gt({ context: "Hermes session source" })`Desktop`;
  if (source === "gui") return gt({ context: "Hermes session source, the Hermes app" })`App`;
  return SOURCE_NAMES[source] ?? source;
}

function SessionTime({ at }: { readonly at: string }) {
  const nowMinute = useNowMinute();
  const m = useMessages();
  return formatRelativeTimeLabel(at, Date.parse(`${nowMinute}:00.000Z`), m);
}

/** A bot's Hermes sessions, from every surface, with a new chat and its main chat on top. */
function BotSessions(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly busy: boolean;
  readonly onNewChat: () => void;
  readonly onOpen: (session: BotSession) => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    serverEnvironment.botSessions({
      environmentId: props.environmentId,
      input: { id: props.bot.id },
    }),
  );
  const sessions = query.data?.sessions ?? null;
  return (
    <SidebarMenuSub aria-label={gt`Sessions of ${{ name: props.bot.name }}`} className="mx-2.5">
      <SidebarMenuSubItem>
        <SidebarMenuSubButton
          render={<button type="button" />}
          size="sm"
          aria-disabled={props.busy}
          onClick={props.onNewChat}
        >
          <PlusIcon className="size-3.5" />
          <span>
            <T>New chat</T>
          </span>
        </SidebarMenuSubButton>
      </SidebarMenuSubItem>
      {sessions === null ? (
        <li className="px-2 py-1 text-muted-foreground text-xs">
          {query.error === null ? (
            <T>Loading sessions…</T>
          ) : (
            <T>
              Could not load sessions: <Var>{query.error}</Var>
            </T>
          )}
        </li>
      ) : sessions.length === 0 ? (
        <li className="px-2 py-1 text-muted-foreground text-xs">
          <T>No Hermes sessions yet.</T>
        </li>
      ) : (
        sessions.map((session) => (
          <SidebarMenuSubItem key={session.hermesSessionId}>
            <SidebarMenuSubButton
              render={<button type="button" />}
              size="sm"
              className="h-auto py-1"
              aria-disabled={props.busy}
              onClick={() => props.onOpen(session)}
            >
              {session.isMain ? (
                <BotAvatar
                  avatar={props.bot.avatar}
                  color={props.bot.color}
                  imageUrl={props.bot.avatarUrl}
                />
              ) : null}
              <span className="flex min-w-0 flex-1 flex-col items-start">
                <span className="w-full truncate text-start">
                  {session.isMain ? <T>Main chat</T> : (session.title ?? <T>Untitled</T>)}
                </span>
                <span className="w-full truncate text-start text-2xs text-muted-foreground">
                  <SessionSource source={session.source} /> ·{" "}
                  <SessionTime at={session.lastActiveAt} />
                </span>
              </span>
            </SidebarMenuSubButton>
          </SidebarMenuSubItem>
        ))
      )}
    </SidebarMenuSub>
  );
}

/** The Bots view of the sidebar: each Hermes profile expands to its sessions. */
export function SidebarBots({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const bots = useBots(environmentId);
  const newChat = useAtomCommand(serverEnvironment.newBotChat, { reportFailure: false });
  const openSession = useAtomCommand(serverEnvironment.openBotSession, { reportFailure: false });
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [expanded, setExpanded] = useState<ReadonlySet<Bot["id"]>>(() => new Set());
  const [busy, setBusy] = useState<Bot["id"] | null>(null);

  const toggle = (id: Bot["id"]) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const go = async (bot: Bot, run: () => Promise<AtomCommandResult<BotChatResult, unknown>>) => {
    if (busy !== null) return;
    setBusy(bot.id);
    const result = await run();
    setBusy(null);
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
        {bots.map((bot) => {
          const open = expanded.has(bot.id);
          return (
            <li key={bot.id}>
              <SidebarMenuButton aria-expanded={open} onClick={() => toggle(bot.id)}>
                <ChevronRightIcon
                  className={cn(
                    "size-3.5 shrink-0 text-muted-foreground transition-transform",
                    open && "rotate-90",
                  )}
                />
                <BotAvatar avatar={bot.avatar} color={bot.color} imageUrl={bot.avatarUrl} />
                <span className="min-w-0 truncate">{bot.name}</span>
                <span className="ms-auto shrink-0 text-muted-foreground text-xs">@{bot.slug}</span>
              </SidebarMenuButton>
              {open ? (
                <BotSessions
                  environmentId={environmentId}
                  bot={bot}
                  busy={busy !== null}
                  onNewChat={() =>
                    void go(bot, () =>
                      newChat({
                        environmentId,
                        input: { id: bot.id, commandId: CommandId.make(randomUUID()) },
                      }),
                    )
                  }
                  onOpen={(session) =>
                    void go(bot, () =>
                      openSession({
                        environmentId,
                        input: {
                          id: bot.id,
                          hermesSessionId: session.hermesSessionId,
                          commandId: CommandId.make(randomUUID()),
                        },
                      }),
                    )
                  }
                />
              ) : null}
            </li>
          );
        })}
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
