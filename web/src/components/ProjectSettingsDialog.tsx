import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import { Select, SelectContent, SelectItem, SelectItemIndicator, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { BanIcon, CheckIcon, ChevronDownIcon, ClipboardCopyIcon, LogOutIcon, SmilePlusIcon, Trash2Icon, XIcon, type LucideIcon } from "lucide-react";
import { completedModes, runProjectAction } from "@/components/ProjectMenu";
import { Button, buttonVariants } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { toast } from "@/components/ui/toaster";
import { t, tf, useLocale } from "@/lib/i18n";
import { PROJECT_EMOJIS, projectColorKey, projectColorVar, parseProjectIcon } from "@/lib/project-style";
import { actions, projectUpdateError, prefsOf, profileOf, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import {
  DEFAULT_COMPLETED_MODE,
  PROJECT_COLORS,
  PROJECT_DESCRIPTION_MAX_LENGTH,
  type CompletedMode,
  type InvitePolicy,
  type Project,
  type ProjectColor,
  type ProjectUpdate,
} from "../../../shared/types.ts";

type Props = { project: Project; open: boolean; onOpenChange: (open: boolean) => void; onClosed?: () => void };

/**
 * Shared settings (name, icon, color, who can invite) and this user's own settings for one project.
 * Every change applies right away, like the project menu; the name saves on Enter, on blur and on close.
 */
export function ProjectSettingsDialog({ project, open, onOpenChange, onClosed }: Props) {
  const { user, tasks } = useStore(); // also re-renders when prefs change
  const locale = useLocale();
  const isOwner = project.ownerId === user?.id;
  const shared = project.members.length > 1;
  const hasTasks = [...tasks.values()].some((task) => task.projectId === project.id);
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? "");
  const [nameError, setNameError] = useState("");
  const [error, setError] = useState("");
  const isOpen = useRef(open);
  isOpen.current = open;
  const ids = useId();

  async function save(patch: ProjectUpdate) {
    setError("");
    try {
      await actions.updateProject(project.id, patch, { toast: false });
    } catch (err) {
      // Closed meanwhile: there's nowhere inline to say it.
      if (isOpen.current) setError(projectUpdateError(err, patch));
      else toast.error(projectUpdateError(err, patch));
    }
  }

  function commitName() {
    const next = name.trim();
    if (!next) {
      setNameError(t("projectSettings.nameRequired", locale));
      return;
    }
    setNameError("");
    if (next !== project.name) void save({ name: next });
  }

  function commitDescription() {
    const trimmed = description.trim();
    const next = trimmed.length > 0 ? trimmed : null;
    if (next !== (project.description ?? null)) void save({ description: next });
  }

  const owner = profileOf(project.ownerId);
  const ownerName = owner ? `@${owner.username}` : t("common.deletedUser", locale);

  return (
    <ResponsiveSheet
      open={open}
      onClosed={onClosed}
      onOpenChange={(next) => {
        if (!next) {
          const patch: ProjectUpdate = {};
          if (name.trim() && name.trim() !== project.name) patch.name = name.trim();
          const descNext = description.trim() || null;
          if (descNext !== (project.description ?? null)) patch.description = descNext;
          if (Object.keys(patch).length > 0) void save(patch);
        }
        onOpenChange(next);
        if (next) {
          setName(project.name);
          setDescription(project.description ?? "");
        } else {
          setError("");
          setNameError("");
        }
      }}
      title={t("projectSettings.title", locale)}
      description={tf("projectSettings.desc", { name: project.name }, locale)}
      closeLabel={t("projectSettings.done", locale)}
      initialFocus={matchMedia("(pointer: coarse)").matches ? "content" : undefined}
      dialogClassName="gap-4"
    >

        <Group id={`${ids}-everyone`} title={t("projectSettings.forEveryone", locale)} hint={t("projectSettings.forEveryoneHint", locale)}>
          <Field name="name" invalid={Boolean(nameError)} className="flex flex-col gap-2">
            <FieldLabel className="text-sm font-medium">{t("projectSettings.name", locale)}</FieldLabel>
            <Input
              value={name}
              onChange={(e) => (setName(e.currentTarget.value), setNameError(""))}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                commitName();
              }}
              required
              maxLength={100}
              autoComplete="off"
              className="h-9 text-base sm:text-sm"
            />
            {nameError && (
              <FieldError match aria-live="polite" className="text-xs text-destructive">
                {nameError}
              </FieldError>
            )}
          </Field>

          <Field name="description" className="flex flex-col gap-2">
            <FieldLabel className="text-sm font-medium">{t("projectSettings.description", locale)}</FieldLabel>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.currentTarget.value)}
              onBlur={commitDescription}
              rows={2}
              maxLength={PROJECT_DESCRIPTION_MAX_LENGTH}
              placeholder={t("projectSettings.descriptionPlaceholder", locale)}
              className="min-h-[60px] w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 sm:text-sm"
            />
          </Field>

          <IconPicker icon={project.icon} onChange={(icon) => void save({ icon })} />

          <ColorPicker color={project.color} onChange={(color) => void save({ color })} />

          <Field className="flex flex-col gap-2">
            <FieldLabel className="text-sm font-medium">{t("projectSettings.whoCanInvite", locale)}</FieldLabel>
            <RadioGroup<InvitePolicy>
              value={project.invitePolicy}
              readOnly={!isOwner}
              onValueChange={(value) => value && value !== project.invitePolicy && void save({ invitePolicy: value })}
              className="gap-2"
              aria-describedby={isOwner ? undefined : `${ids}-invite-note`}
            >
              <PolicyOption value="members" label={t("projectSettings.inviteMembers", locale)} hint={t("projectSettings.inviteMembersHint", locale)} />
              <PolicyOption
                value="owner"
                label={isOwner ? t("projectSettings.inviteOwner", locale) : tf("projectSettings.inviteOwnerOther", { name: ownerName }, locale)}
                hint={t("projectSettings.inviteOwnerHint", locale)}
              />
            </RadioGroup>
            <p id={`${ids}-invite-note`} className="text-xs text-muted-foreground">
              {isOwner
                ? t("projectSettings.inviteLinksNote", locale)
                : tf("projectSettings.inviteReadOnly", { name: ownerName }, locale)}
            </p>
          </Field>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </Group>

        <Group id={`${ids}-me`} title={t("projectSettings.justForMe", locale)} hint={t("projectSettings.justForMeHint", locale)}>
          {hasTasks && <CompletedSelect project={project} />}
          <div className="flex flex-col divide-y rounded-lg border">
            {shared && (
              <>
                <SwitchRow
                  label={t("projectSettings.push", locale)}
                  checked={Boolean(prefsOf(project.id).push)}
                  onChange={() => void actions.toggleProjectPush(project.id)}
                />
                <SwitchRow
                  label={t("project.muteAlerts", locale)}
                  checked={Boolean(prefsOf(project.id).muted)}
                  onChange={() => void runProjectAction(project, "toggle-mute")}
                />
              </>
            )}
            <SwitchRow
              label={t("projectSettings.archived", locale)}
              hint={t("projectSettings.archivedHint", locale)}
              checked={Boolean(prefsOf(project.id).archived)}
              onChange={() => void runProjectAction(project, "toggle-archive")}
            />
          </div>
        </Group>

        <Group id={`${ids}-actions`} title={t("projectSettings.actions", locale)}>
          <ProjectActions project={project} isOwner={isOwner} hasTasks={hasTasks} />
        </Group>
      </ResponsiveSheet>
  );
}

function ActionRow({ icon: Icon, label, destructive = false, onClick }: { icon: LucideIcon; label: string; destructive?: boolean; onClick: () => void }) {
  return (
    <button
      type="button" onClick={onClick}
      className={cn(
        "flex min-h-11 w-full items-center gap-3 px-3 text-left text-sm outline-none first:rounded-t-lg last:rounded-b-lg hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring md:min-h-10",
        destructive && "text-destructive",
      )}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {label}
    </button>
  );
}

/** What can be done with the whole project. The ways out of it come last, in a box of their own; each asks first. */
function ProjectActions({ project, isOwner, hasTasks }: { project: Project; isOwner: boolean; hasTasks: boolean }) {
  const locale = useLocale();
  const run = (value: string) => () => void runProjectAction(project, value);
  const box = "flex flex-col divide-y rounded-lg border";
  return (
    <>
      {hasTasks && (
        <div className={box}>
          <ActionRow icon={ClipboardCopyIcon} label={t("project.copyMarkdown", locale)} onClick={run("copy-markdown")} />
        </div>
      )}
      <div className={box}>
        {isOwner ? (
          <>
            {project.members.length > 1 && <ActionRow icon={LogOutIcon} label={t("project.leave", locale)} onClick={run("transfer-leave")} />}
            <ActionRow icon={Trash2Icon} label={t("project.delete", locale)} destructive onClick={run("delete")} />
          </>
        ) : (
          <ActionRow icon={LogOutIcon} label={t("project.leave", locale)} destructive onClick={run("leave")} />
        )}
      </div>
    </>
  );
}

function Group({ id, title, hint, children }: { id: string; title: string; hint?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1 border-b pb-2">
        <h3 id={id} className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          {title}
        </h3>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function PolicyOption({ value, label, hint }: { value: InvitePolicy; label: string; hint: string }) {
  return (
    <Field className="flex-row items-start gap-2">
      <Radio value={value} className="mt-1">
        <RadioIndicator />
      </Radio>
      <div className="flex flex-col gap-1">
        <FieldLabel className="text-sm">{label}</FieldLabel>
        <FieldDescription className="text-xs text-muted-foreground">{hint}</FieldDescription>
      </div>
    </Field>
  );
}

function IconPicker({ icon, onChange }: { icon: string | null; onChange: (icon: string | null) => void }) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState("");
  const labelId = useId();

  function pick(next: string | null) {
    if (next !== icon) onChange(next);
    setOpen(false);
  }

  function applyTyped() {
    const emoji = parseProjectIcon(typed);
    if (!emoji) {
      setTypedError(t("projectSettings.notEmoji", locale));
      return;
    }
    pick(emoji);
  }

  return (
    <div className="flex flex-col gap-2">
      <span id={labelId} className="text-sm font-medium">
        {t("projectSettings.icon", locale)}
      </span>
      <div className="flex items-center gap-2">
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            setTyped("");
            setTypedError("");
          }}
        >
          <PopoverTrigger
            aria-labelledby={`${labelId} ${labelId}-value`}
            className={buttonVariants({ variant: "outline", className: "h-9 min-w-24 justify-start gap-2 px-3" })}
          >
            {icon ? (
              <span aria-hidden="true" className="text-lg leading-none">
                {icon}
              </span>
            ) : (
              <SmilePlusIcon aria-hidden="true" className="text-muted-foreground" />
            )}
            <span id={`${labelId}-value`} className={cn("text-sm", icon ? "sr-only" : "text-muted-foreground")}>
              {icon ?? t("projectSettings.noIcon", locale)}
            </span>
            <ChevronDownIcon aria-hidden="true" className="ml-auto text-muted-foreground" />
          </PopoverTrigger>
          <PopoverContent align="start" collisionPadding={8} className="flex w-[min(19rem,calc(100vw-2rem))] flex-col gap-3 p-3">
            <PopoverTitle className="text-sm font-medium">{t("projectSettings.chooseIcon", locale)}</PopoverTitle>
            <div className="grid grid-cols-8 gap-1">
              {PROJECT_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  aria-pressed={emoji === icon}
                  onClick={() => pick(emoji)}
                  className={cn(
                    "flex aspect-square items-center justify-center rounded-md text-xl leading-none outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
                    emoji === icon && "bg-muted ring-1 ring-border",
                  )}
                >
                  {emoji}
                </button>
              ))}
            </div>
            <Field invalid={Boolean(typedError)} className="flex flex-col gap-2">
              <FieldLabel className="text-xs text-muted-foreground">{t("projectSettings.pasteEmoji", locale)}</FieldLabel>
              <div className="flex gap-2">
                <Input
                  value={typed}
                  onChange={(e) => (setTyped(e.currentTarget.value), setTypedError(""))}
                  onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    applyTyped();
                  }}
                  maxLength={16}
                  autoComplete="off"
                  className="h-8 min-w-0 flex-1 text-base sm:text-sm"
                />
                <Button type="button" size="sm" variant="outline" className="h-8" onClick={applyTyped}>
                  {t("projectSettings.useEmoji", locale)}
                </Button>
              </div>
              {typedError && (
                <FieldError match aria-live="polite" className="text-xs text-destructive">
                  {typedError}
                </FieldError>
              )}
            </Field>
            {icon && (
              <PopoverClose
                onClick={() => onChange(null)}
                className={buttonVariants({ variant: "ghost", size: "sm", className: "justify-start text-muted-foreground" })}
              >
                <XIcon aria-hidden="true" />
                {t("projectSettings.removeIcon", locale)}
              </PopoverClose>
            )}
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}

function ColorPicker({ color, onChange }: { color: ProjectColor | null; onChange: (color: ProjectColor | null) => void }) {
  const locale = useLocale();
  const current = color ? t(projectColorKey[color], locale) : t("projectSettings.noColor", locale);
  const swatch =
    "size-8 rounded-full border-transparent outline-none ring-offset-2 ring-offset-background focus-visible:ring-2 focus-visible:ring-ring data-checked:ring-2 data-checked:ring-foreground";
  return (
    <Field className="flex flex-col gap-2">
      <FieldLabel className="text-sm font-medium">
        {t("projectSettings.color", locale)}
        <span aria-hidden="true" className="font-normal text-muted-foreground"> · {current}</span>
      </FieldLabel>
      <RadioGroup
        value={color ?? "none"}
        onValueChange={(value) => {
          const next = value === "none" || value === null ? null : (value);
          if (next !== color) onChange(next);
        }}
        className="flex flex-row flex-wrap gap-2"
      >
        <Radio value="none" aria-label={t("projectSettings.noColor", locale)} title={t("projectSettings.noColor", locale)} className={cn(swatch, "border-input bg-background text-muted-foreground")}>
          <BanIcon aria-hidden="true" className="size-4" />
        </Radio>
        {PROJECT_COLORS.map((c) => (
          <Radio
            key={c}
            value={c}
            aria-label={t(projectColorKey[c], locale)}
            title={t(projectColorKey[c], locale)}
            className={swatch}
            style={{ background: projectColorVar(c) }}
          >
            <RadioIndicator className="flex size-auto items-center justify-center bg-transparent">
              <CheckIcon aria-hidden="true" className="size-4 text-background" strokeWidth={3} />
            </RadioIndicator>
          </Radio>
        ))}
      </RadioGroup>
    </Field>
  );
}

function CompletedSelect({ project }: { project: Project }) {
  const { user } = useStore();
  const locale = useLocale();
  const override = prefsOf(project.id).completed ?? null;
  const defaultMode = user?.defaultCompleted ?? DEFAULT_COMPLETED_MODE;
  const defaultShort = t(completedModes.find((m) => m.value === defaultMode)!.shortKey, locale);
  const items = [
    { value: "default", label: tf("completed.useDefault", { mode: defaultShort }, locale) },
    ...completedModes.map((m) => ({ value: m.value, label: t(m.labelKey, locale) })),
  ];
  return (
    <Field className="flex flex-col gap-2">
      <FieldLabel className="text-sm font-medium">{t("project.completedTasks", locale)}</FieldLabel>
      <Select
        items={items}
        value={override ?? "default"}
        onValueChange={(value) =>
          value && void actions.setProjectPrefs(project.id, { completed: value === "default" ? null : (value as CompletedMode) })
        }
      >
        <SelectTrigger className={buttonVariants({ variant: "outline", className: "h-9 w-full justify-between font-normal" })}>
          <SelectValue />
          <ChevronDownIcon aria-hidden="true" className="text-muted-foreground" />
        </SelectTrigger>
        <SelectContent collisionPadding={8}>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
              <SelectItemIndicator className="ml-auto">
                <CheckIcon aria-hidden="true" className="size-4" />
              </SelectItemIndicator>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

function SwitchRow({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: () => void }) {
  return (
    <Field className="flex-row items-center justify-between gap-4 px-3 py-2">
      <div className="flex flex-col gap-1">
        <FieldLabel className="text-sm">{label}</FieldLabel>
        {hint && <FieldDescription className="text-xs text-muted-foreground">{hint}</FieldDescription>}
      </div>
      <Switch checked={checked} onCheckedChange={(next) => next !== checked && onChange()}>
        <SwitchThumb />
      </Switch>
    </Field>
  );
}
