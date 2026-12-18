import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import {
  AuthOrchestrationOperateScope,
  BOT_MEMORY_MAX_BYTES,
  BotSlug,
  type Bot,
  type EnvironmentId,
  type ProjectId,
  type ScheduledTask,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT } from "gt-react";
import * as Schema from "effect/Schema";
import { BookTextIcon, MoreHorizontalIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { cn } from "~/lib/utils";
import { BotAvatar } from "../bots/BotAvatar";
import { PageEmptyState } from "../PageEmptyState";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  BOT_COLORS,
  botMemoryBytes,
  botMemoryFits,
  botSchedules,
  botSlugFromName,
} from "./botsSettings.logic";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";

const isBotSlug = Schema.is(BotSlug);
const FIRST_PROJECT = "first-project";

function reportFailure(title: string, failure: unknown) {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: failure instanceof Error ? failure.message : String(failure),
    }),
  );
}

export interface BotFields {
  readonly name: string;
  readonly slug: BotSlug;
  readonly avatar: string;
  readonly color: string;
  readonly role: string;
  readonly homeProjectId: ProjectId | null;
}

/** Bots of the selected environment: persona, home chat project, memory, and their schedules. */
export function BotsSettings() {
  const gt = useGT();
  const { environment, connectedEnvironments } = useSettingsScope();
  const environmentId = (environment ?? connectedEnvironments[0])?.environmentId ?? null;
  const botsQuery = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.bots({ environmentId, input: {} }),
  );
  const tasksQuery = useEnvironmentQuery(
    environmentId === null
      ? null
      : serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const allProjects = useProjects();
  const canOperate = useAtomValue(serverEnvironment.createBot.permissionAtom(environmentId));
  const create = useAtomCommand(serverEnvironment.createBot, { label: "bot create" });
  const update = useAtomCommand(serverEnvironment.updateBot, { label: "bot update" });
  const remove = useAtomCommand(serverEnvironment.deleteBot, { label: "bot delete" });
  if (environmentId === null) {
    return (
      <BotsSettingsView
        environmentId={null}
        bots={null}
        error={null}
        tasks={[]}
        projects={[]}
        canOperate={false}
        onSave={async () => false}
        onDelete={() => {}}
        renderMemory={() => null}
      />
    );
  }
  const operable = () => readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const save = async (bot: Bot | null, fields: BotFields) => {
    if (!operable()) return false;
    const result =
      bot === null
        ? await create({ environmentId, input: fields })
        : await update({ environmentId, input: { id: bot.id, ...fields } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt`Could not save the bot`, squashAtomCommandFailure(result));
    }
    return result._tag === "Success";
  };
  const deleteBot = async (bot: Bot) => {
    if (!operable()) return;
    const message = `${gt`Delete @${{ slug: bot.slug }}?`}\n${gt`Its memory is deleted too. Its home chat stays as a thread. This cannot be undone.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (!confirmed) return;
    const result = await remove({ environmentId, input: { id: bot.id } });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      reportFailure(gt`Could not delete the bot`, squashAtomCommandFailure(result));
    }
  };
  return (
    <BotsSettingsView
      environmentId={environmentId}
      bots={botsQuery.data?.bots ?? null}
      error={botsQuery.error}
      tasks={tasksQuery.data?.tasks ?? []}
      projects={allProjects.filter((project) => project.environmentId === environmentId)}
      canOperate={canOperate}
      onSave={save}
      onDelete={(bot) => void deleteBot(bot)}
      renderMemory={(bot, onClose) => (
        <BotMemoryDialog
          environmentId={environmentId}
          bot={bot}
          canOperate={canOperate}
          onClose={onClose}
        />
      )}
    />
  );
}

type BotProject = Pick<ReturnType<typeof useProjects>[number], "id" | "title" | "archivedAt">;

export function BotsSettingsView({
  environmentId,
  bots,
  error,
  tasks,
  projects,
  canOperate,
  onSave,
  onDelete,
  renderMemory,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly bots: ReadonlyArray<Bot> | null;
  readonly error: string | null;
  readonly tasks: ReadonlyArray<ScheduledTask>;
  readonly projects: ReadonlyArray<BotProject>;
  readonly canOperate: boolean;
  /** Resolves true once saved. */
  readonly onSave: (bot: Bot | null, fields: BotFields) => Promise<boolean>;
  readonly onDelete: (bot: Bot) => void;
  readonly renderMemory: (bot: Bot, onClose: () => void) => ReactNode;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const [editing, setEditing] = useState<{ readonly bot: Bot | null } | null>(null);
  const [memoryBot, setMemoryBot] = useState<Bot | null>(null);
  return (
    <SettingsPageContainer>
      <SettingsSection
        {...setting("bots")}
        variant="plain"
        description={gt`A bot is a named agent with a role and its own memory. Open its home chat from the sidebar, or ask it in any thread by starting a message with @ and its name.`}
        headerAction={
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={environmentId === null || !canOperate}
            onClick={() => setEditing({ bot: null })}
          >
            <PlusIcon className="size-3" />
            <T>New bot</T>
          </Button>
        }
      >
        <SettingsSection title={gt`Bots`} hideTitle>
          {environmentId === null ? (
            <SettingsRow
              title={gt`No environment connected`}
              description={gt`Connect an environment to manage its bots.`}
            />
          ) : error ? (
            <SettingsRow title={gt`Could not load bots`} description={error} />
          ) : bots === null ? (
            <SettingsRow title={gt`Loading bots…`} />
          ) : bots.length === 0 ? (
            <PageEmptyState
              className="py-8"
              icon={<BotAvatar avatar="🤖" color={BOT_COLORS[0]} className="size-8 text-base" />}
              title={gt`No bots yet`}
              description={gt`Create a bot to give an agent a name, a role, and a memory it keeps between chats.`}
            />
          ) : (
            bots.map((bot) => (
              <BotRow
                key={bot.id}
                environmentId={environmentId}
                bot={bot}
                schedules={botSchedules(tasks, bot.id)}
                canOperate={canOperate}
                onEdit={() => setEditing({ bot })}
                onMemory={() => setMemoryBot(bot)}
                onDelete={() => onDelete(bot)}
              />
            ))
          )}
        </SettingsSection>
      </SettingsSection>
      {editing !== null ? (
        <BotEditorDialog
          bot={editing.bot}
          projects={projects.filter(
            (project) => project.archivedAt == null || project.id === editing.bot?.homeProjectId,
          )}
          onSave={(fields) => onSave(editing.bot, fields)}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {memoryBot !== null ? renderMemory(memoryBot, () => setMemoryBot(null)) : null}
    </SettingsPageContainer>
  );
}

function BotRow({
  environmentId,
  bot,
  schedules,
  canOperate,
  onEdit,
  onMemory,
  onDelete,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly schedules: ReturnType<typeof botSchedules>;
  readonly canOperate: boolean;
  readonly onEdit: () => void;
  readonly onMemory: () => void;
  readonly onDelete: () => void;
}) {
  const gt = useGT();
  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 items-center gap-2">
          <BotAvatar avatar={bot.avatar} color={bot.color} />
          <span className="truncate">{bot.name}</span>
          <span className="font-normal text-muted-foreground">@{bot.slug}</span>
        </span>
      }
      description={
        bot.role ? <span className="line-clamp-2">{bot.role}</span> : gt`No role written yet.`
      }
      status={
        schedules.length === 0 ? null : (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <T>Schedules:</T>
            {schedules.map((task) => (
              <Link
                key={task.id}
                to="/settings/scheduled-tasks"
                search={{ environmentId, taskId: task.id }}
                className="underline-offset-2 hover:underline"
              >
                {task.title}
              </Link>
            ))}
          </span>
        )
      }
      control={
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Actions for @${{ slug: bot.slug }}`}
              />
            }
          >
            <MoreHorizontalIcon className="size-4" />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem disabled={!canOperate} onClick={onEdit}>
              <PencilIcon />
              <T>Edit</T>
            </MenuItem>
            <MenuItem onClick={onMemory}>
              <BookTextIcon />
              <T>Memory</T>
            </MenuItem>
            <MenuSeparator />
            <MenuItem disabled={!canOperate} onClick={onDelete}>
              <Trash2Icon />
              <T context="verb, delete the bot">Delete</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      }
    />
  );
}

function BotEditorDialog({
  bot,
  projects,
  onSave,
  onClose,
}: {
  readonly bot: Bot | null;
  readonly projects: ReadonlyArray<BotProject>;
  readonly onSave: (fields: BotFields) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [name, setName] = useState(bot?.name ?? "");
  const [slug, setSlug] = useState(bot?.slug ?? "");
  const [slugEdited, setSlugEdited] = useState(bot !== null);
  const [avatar, setAvatar] = useState(bot?.avatar ?? "🤖");
  const [color, setColor] = useState<string>(bot?.color ?? BOT_COLORS[0]);
  const [role, setRole] = useState(bot?.role ?? "");
  const [homeProjectId, setHomeProjectId] = useState<string>(bot?.homeProjectId ?? FIRST_PROJECT);
  const [saving, setSaving] = useState(false);
  const shownSlug = slugEdited ? slug : botSlugFromName(name);
  const slugValid = isBotSlug(shownSlug);

  const submit = async () => {
    if (saving || !name.trim() || !avatar.trim() || !isBotSlug(shownSlug)) return;
    const fields: BotFields = {
      name: name.trim(),
      slug: shownSlug,
      avatar: avatar.trim(),
      color,
      role: role.trim(),
      homeProjectId: homeProjectId === FIRST_PROJECT ? null : (homeProjectId as ProjectId),
    };
    setSaving(true);
    const saved = await onSave(fields);
    setSaving(false);
    if (saved) onClose();
  };

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{bot === null ? gt`New bot` : gt`Edit bot`}</DialogTitle>
          <DialogDescription>
            <T>
              The role is its standing instructions. It uses the model of the thread that runs it.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <fieldset disabled={saving} className="min-w-0 space-y-4">
            <div className="flex items-end gap-3">
              <div className="w-16 space-y-1.5">
                <Label htmlFor="bot-avatar">
                  <T>Avatar</T>
                </Label>
                <Input
                  id="bot-avatar"
                  className="text-center"
                  maxLength={16}
                  value={avatar}
                  onChange={(event) => setAvatar(event.target.value)}
                />
              </div>
              <div className="min-w-0 flex-1 space-y-1.5">
                <Label htmlFor="bot-name">
                  <T>Name</T>
                </Label>
                <Input
                  id="bot-name"
                  maxLength={80}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bot-slug">
                <T>Mention name</T>
              </Label>
              <Input
                id="bot-slug"
                maxLength={40}
                value={shownSlug}
                aria-invalid={shownSlug !== "" && !slugValid}
                onChange={(event) => {
                  setSlugEdited(true);
                  setSlug(event.target.value);
                }}
              />
              <p className="text-xs text-muted-foreground">
                {gt`Lowercase letters, digits and dashes. Start a message with @${{ slug: shownSlug }} to ask this bot.`}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label>
                <T>Color</T>
              </Label>
              <div role="radiogroup" aria-label={gt`Color`} className="flex flex-wrap gap-2">
                {BOT_COLORS.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    role="radio"
                    aria-checked={color === swatch}
                    aria-label={swatch}
                    onClick={() => setColor(swatch)}
                    className={cn(
                      "size-6 cursor-pointer rounded-full border-2 border-transparent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      color === swatch && "border-foreground",
                    )}
                    style={{ backgroundColor: swatch }}
                  />
                ))}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bot-home-project">
                <T>Home project</T>
              </Label>
              <Select
                value={homeProjectId}
                onValueChange={(value) => value !== null && setHomeProjectId(value)}
              >
                <SelectTrigger id="bot-home-project" size="sm">
                  <SelectValue>
                    {homeProjectId === FIRST_PROJECT
                      ? gt`First project`
                      : (projects.find((project) => project.id === homeProjectId)?.title ??
                        homeProjectId)}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value={FIRST_PROJECT}>{gt`First project`}</SelectItem>
                  {projects.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.title}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <p className="text-xs text-muted-foreground">
                <T>Its home chat runs in this project.</T>
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bot-role">
                <T>Role</T>
              </Label>
              <Textarea
                id="bot-role"
                rows={6}
                maxLength={8000}
                placeholder={gt`You review pull requests. Point out bugs and risky changes first.`}
                value={role}
                onChange={(event) => setRole(event.target.value)}
              />
            </div>
          </fieldset>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="sm" disabled={saving} />}>
            <T>Cancel</T>
          </DialogClose>
          <Button
            size="sm"
            disabled={saving || !name.trim() || !avatar.trim() || !slugValid}
            onClick={() => void submit()}
          >
            {bot === null ? gt`Create bot` : gt`Save bot`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function BotMemoryDialog({
  environmentId,
  bot,
  canOperate,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly canOperate: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const memoryQuery = useEnvironmentQuery(
    serverEnvironment.botMemory({ environmentId, input: { id: bot.id } }),
  );
  const write = useAtomCommand(serverEnvironment.writeBotMemory, { label: "bot memory write" });
  const save = async (text: string) => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return false;
    const result = await write({ environmentId, input: { id: bot.id, text } });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        reportFailure(gt`Could not save the memory`, squashAtomCommandFailure(result));
      }
      return false;
    }
    memoryQuery.refresh();
    return true;
  };
  return (
    <BotMemoryEditor
      bot={bot}
      text={memoryQuery.data?.text ?? null}
      error={memoryQuery.error}
      canOperate={canOperate}
      onSave={save}
      onClose={onClose}
    />
  );
}

export function BotMemoryEditor({
  bot,
  text: savedText,
  error,
  canOperate,
  onSave,
  onClose,
}: {
  readonly bot: Bot;
  /** Null while the memory loads. */
  readonly text: string | null;
  readonly error: string | null;
  readonly canOperate: boolean;
  /** Resolves true once saved. */
  readonly onSave: (text: string) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const text = draft ?? savedText ?? "";
  const bytes = botMemoryBytes(text);
  const fits = botMemoryFits(text);
  const loaded = savedText !== null;

  const save = async () => {
    if (saving || !fits || draft === null) return;
    setSaving(true);
    const saved = await onSave(draft);
    setSaving(false);
    if (saved) onClose();
  };

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{gt`Memory of @${{ slug: bot.slug }}`}</DialogTitle>
          <DialogDescription>
            <T>
              The bot reads this at the start of each chat and updates it as it learns. Edit it to
              correct or remove what it keeps.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {error ? (
            <p className="text-sm text-destructive">{error}</p>
          ) : (
            <div className="space-y-1.5">
              <Textarea
                aria-label={gt`Memory`}
                rows={14}
                disabled={!loaded || saving || !canOperate}
                placeholder={loaded ? gt`Nothing remembered yet.` : gt`Loading memory…`}
                value={text}
                onChange={(event) => setDraft(event.target.value)}
              />
              <p
                className={cn(
                  "text-right text-xs tabular-nums",
                  fits ? "text-muted-foreground" : "text-destructive",
                )}
              >
                {gt`${{ used: (bytes / 1024).toFixed(1) }} of ${{ cap: BOT_MEMORY_MAX_BYTES / 1024 }} KB`}
              </p>
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="sm" disabled={saving} />}>
            <T>Cancel</T>
          </DialogClose>
          <Button
            size="sm"
            disabled={saving || !canOperate || !fits || draft === null}
            onClick={() => void save()}
          >
            {gt`Save memory`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
