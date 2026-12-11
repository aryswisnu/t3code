import type {
  EnvironmentId,
  JiraTicket,
  ScopedThreadRef,
  ThreadIssueLink,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useId, useRef, useState, type FormEvent, type MouseEvent } from "react";

import { useOpenInSystemBrowser } from "~/browser/useOpenInSystemBrowser";
import { JiraIcon } from "~/components/Icons";
import { cn } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS,
  THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS,
} from "./threadDetailsPanelStyles";
import {
  jiraBrowseUrl,
  jiraIssueLinkKey,
  parseJiraKeyInput,
  resolveThreadJiraTicket,
} from "./threadJiraTicket.logic";

const jiraTicketAtom = Atom.family((id: string) => {
  const [environmentId, key] = id.split("\u0000") as [EnvironmentId, string];
  return Atom.make((get) =>
    serverEnvironment.jiraTicket.run(get.registry, { environmentId, input: { key } }),
  ).pipe(Atom.setIdleTTL(5 * 60_000), Atom.withLabel(`jira-ticket:${key}`));
});

function statusVariant(category: string | null) {
  if (category === "done") return "success";
  if (category === "indeterminate") return "info";
  return "secondary";
}

export function ThreadDetailsJiraRowView({
  ticket,
  linked,
  connected,
  onOpen,
  onAttach,
  onRemove,
}: {
  /** Null when the thread has no ticket yet. */
  ticket: Pick<JiraTicket, "key" | "url" | "summary" | "status"> | null;
  linked: boolean;
  /** False when no Jira credential is saved; null until the server answers. */
  connected: boolean | null;
  onOpen: (event: MouseEvent<HTMLAnchorElement>, url: string) => void;
  /** Resolves false when the ticket could not be saved. */
  onAttach: (key: string) => Promise<boolean>;
  onRemove: () => void;
}) {
  const gt = useGT();
  const inputId = useId();
  const anchorRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [pending, setPending] = useState(false);

  const openEditor = (next: boolean) => {
    setOpen(next);
    if (next) {
      setDraft(ticket?.key ?? "");
      setInvalid(false);
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const key = parseJiraKeyInput(draft);
    if (key === null) {
      setInvalid(true);
      return;
    }
    setPending(true);
    const saved = await onAttach(key);
    setPending(false);
    if (saved) setOpen(false);
  };

  return (
    <div
      ref={anchorRef}
      role="group"
      aria-label={gt`Jira ticket`}
      data-testid="thread-details-jira"
      className={THREAD_DETAILS_PANEL_SPLIT_GROUP_CLASS}
    >
      {ticket ? (
        <SharedTooltipTrigger
          label={ticket.summary}
          disabled={!ticket.summary}
          render={
            <ThreadDetailsControl
              part="primary"
              variant="ghost"
              size="sm"
              render={
                <a
                  href={ticket.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => onOpen(event, ticket.url)}
                />
              }
            >
              <JiraIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
              <span className={cn("shrink-0 tabular-nums", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
                {ticket.key}
              </span>
              <span
                className={cn(
                  "min-w-0 flex-1 truncate font-normal text-muted-foreground",
                  THREAD_DETAILS_PANEL_LABEL_CLASS,
                )}
              >
                {ticket.summary}
              </span>
              {ticket.status ? (
                <Badge
                  size="sm"
                  variant={statusVariant(ticket.status.category)}
                  className="ms-auto"
                >
                  {ticket.status.name}
                </Badge>
              ) : null}
            </ThreadDetailsControl>
          }
        />
      ) : (
        <ThreadDetailsControl
          part="primary"
          variant="ghost"
          size="sm"
          tone="muted"
          onClick={() => openEditor(true)}
        >
          <JiraIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
          <span className={cn("truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
            <T>Attach Jira ticket</T>
          </span>
        </ThreadDetailsControl>
      )}
      <span aria-hidden className={THREAD_DETAILS_PANEL_SPLIT_SEPARATOR_CLASS} />
      <Popover open={open} onOpenChange={openEditor}>
        <PopoverTrigger
          render={
            <ThreadDetailsControl
              part="secondary"
              variant="ghost"
              size="sm"
              aria-label={gt`Change Jira ticket`}
            />
          }
        >
          <ChevronDownIcon aria-hidden className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
        </PopoverTrigger>
        <PopoverPopup anchor={anchorRef} align="end" className="w-(--anchor-width)">
          <form className="flex flex-col gap-2" onSubmit={submit}>
            <label htmlFor={inputId} className="font-medium text-xs">
              <T>Jira ticket key</T>
            </label>
            <Input
              id={inputId}
              size="sm"
              value={draft}
              placeholder={gt`AI-4935`}
              autoFocus
              aria-invalid={invalid || undefined}
              onChange={(event) => {
                setDraft(event.currentTarget.value);
                setInvalid(false);
              }}
            />
            {invalid ? (
              <p className="text-destructive-foreground text-xs">
                <T>Enter a key such as AI-4935.</T>
              </p>
            ) : ticket && !linked ? (
              <p className="text-muted-foreground text-xs">
                <T>Found in the branch, worktree, or title. A key you save here wins.</T>
              </p>
            ) : null}
            {connected === false ? (
              <p className="text-muted-foreground text-xs">
                <T>
                  Jira credentials are not set. Add them in Settings, Issue trackers, to show the
                  summary and status.
                </T>
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              {linked ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => {
                    setOpen(false);
                    onRemove();
                  }}
                >
                  <T>Remove</T>
                </Button>
              ) : null}
              <Button type="submit" size="xs" disabled={pending}>
                <T>Save</T>
              </Button>
            </div>
          </form>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

export function ThreadDetailsJiraRow({ threadRef }: { threadRef: ScopedThreadRef }) {
  const thread = useThreadShell(threadRef);
  const resolved = thread ? resolveThreadJiraTicket(thread) : null;
  const query = useEnvironmentQuery(
    resolved ? jiraTicketAtom(`${threadRef.environmentId}\u0000${resolved.key}`) : null,
  );
  const readTicket = useAtomCommand(serverEnvironment.jiraTicket, { reportFailure: false });
  const link = useAtomCommand(threadEnvironment.linkIssue);
  const unlink = useAtomCommand(threadEnvironment.unlinkIssue);
  const openInSystemBrowser = useOpenInSystemBrowser(threadRef.environmentId);
  if (thread === null) return null;

  const environmentId = threadRef.environmentId;
  const threadId = threadRef.threadId;
  const ticket = resolved
    ? (query.data ?? {
        key: resolved.key,
        url: resolved.link?.url ?? jiraBrowseUrl(resolved.key),
        summary: resolved.link?.title === resolved.key ? null : (resolved.link?.title ?? null),
        status: null,
      })
    : null;

  const unlinkCurrent = (current: ThreadIssueLink) =>
    unlink({
      environmentId,
      input: {
        threadId,
        tracker: current.tracker,
        host: current.host,
        scope: current.scope,
        key: current.key,
      },
    });

  const attach = async (key: string) => {
    if (resolved?.link && resolved.key === key) return true;
    const read = await readTicket({ environmentId, input: { key } });
    const found = read._tag === "Success" ? read.value : null;
    const linked = await link({
      environmentId,
      input: {
        threadId,
        ...jiraIssueLinkKey(key),
        projectId: thread.projectId,
        url: found?.url ?? jiraBrowseUrl(key),
        displayKey: key,
        title: found?.summary?.trim() || key,
        source: "manual",
      },
    });
    if (linked._tag === "Failure") return false;
    // The new link is saved first, so a failed swap never leaves the thread without a ticket.
    if (resolved?.link) await unlinkCurrent(resolved.link);
    return true;
  };

  return (
    <ThreadDetailsJiraRowView
      ticket={ticket}
      linked={resolved?.source === "linked"}
      connected={query.data?.connected ?? null}
      onOpen={(event, url) => {
        event.preventDefault();
        void openInSystemBrowser(url).catch(() => window.open(url, "_blank", "noopener"));
      }}
      onAttach={attach}
      onRemove={() => {
        if (resolved?.link) void unlinkCurrent(resolved.link);
      }}
    />
  );
}
