import {
  MenuGroupLabel,
  MenuItem,
  MenuItemIcon,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "@ui-sdk/react/menu";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BellIcon,
  BellOffIcon,
  BellRingIcon,
  ChevronRightIcon,
  ClipboardCopyIcon,
  EraserIcon,
  FilePlusIcon,
  ImageIcon,
  LinkIcon,
  ListChecksIcon,
  LogOutIcon,
  PencilIcon,
  RotateCcwIcon,
  Settings2Icon,
  Trash2Icon,
  UserPlusIcon,
} from "lucide-react";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/components/ui/toaster";
import { t, tf, useLocale, type I18nKey } from "@/lib/i18n";
import { actions, getState, prefsOf, profileOf, useStore } from "@/lib/store";
import { DEFAULT_COMPLETED_MODE, type CompletedMode, type Project } from "../../../shared/types.ts";

/** How each completed-tasks mode is named: in the submenu, and as the sub-trigger's value. */
export const completedModes: { value: CompletedMode; labelKey: I18nKey; shortKey: I18nKey }[] = [
  { value: "section", labelKey: "completed.section", shortKey: "completed.sectionShort" },
  { value: "inline", labelKey: "completed.inline", shortKey: "completed.inlineShort" },
  { value: "hide", labelKey: "completed.hide", shortKey: "completed.hideShort" },
];

/** The actions for one project, where it is listed (the sidebar, the projects home). Inside it, they are in its header and settings. */
export function ProjectMenuItems({ project }: { project: Project }) {
  const { user, tasks } = useStore(); // also re-renders when prefs change
  const locale = useLocale();
  const prefs = prefsOf(project.id);
  const override = prefs.completed ?? null;
  const defaultMode = user?.defaultCompleted ?? DEFAULT_COMPLETED_MODE;
  const muted = Boolean(prefs.muted);
  const archived = Boolean(prefs.archived);
  const push = Boolean(prefs.push);
  const defaultShort = t(completedModes.find((m) => m.value === defaultMode)!.shortKey, locale);
  const short = override ? t(completedModes.find((m) => m.value === override)!.shortKey, locale) : t("completed.default", locale);
  const ariaValue = override ? short : tf("completed.useDefault", { mode: defaultShort }, locale);
  const isOwner = project.ownerId === user?.id;
  const shared = project.members.length > 1;
  let hasTasks = false;
  let doneCount = 0;
  for (const tk of tasks.values()) {
    if (tk.projectId !== project.id) continue;
    hasTasks = true;
    if (tk.done && tk.id > 0) doneCount++;
  }

  return (
    <>
      <MenuItem value="share">
        <MenuItemIcon>
          <UserPlusIcon />
        </MenuItemIcon>
        {t("project.share", locale)}…
      </MenuItem>
      <MenuItem value="new-note">
        <MenuItemIcon>
          <FilePlusIcon />
        </MenuItemIcon>
        {t("notes.new", locale)}
      </MenuItem>
      <MenuItem value="new-link">
        <MenuItemIcon><LinkIcon /></MenuItemIcon>
        {t("links.new", locale)}
      </MenuItem>
      <MenuItem value="new-image">
        <MenuItemIcon><ImageIcon /></MenuItemIcon>
        {t("images.new", locale)}
      </MenuItem>
      <MenuItem value="rename">
        <MenuItemIcon>
          <PencilIcon />
        </MenuItemIcon>
        {t("project.rename", locale)}
      </MenuItem>
      <MenuItem value="settings">
        <MenuItemIcon>
          <Settings2Icon />
        </MenuItemIcon>
        {t("project.settings", locale)}
      </MenuItem>
      <MenuItem value="copy-markdown">
        <MenuItemIcon>
          <ClipboardCopyIcon />
        </MenuItemIcon>
        {t("project.copyMarkdown", locale)}
      </MenuItem>
      {(hasTasks || shared) && <MenuSeparator />}
      {hasTasks && (
        <MenuSub>
          {/* The value text is aria-hidden so typeahead matches "Completed tasks" only; aria-label keeps it for screen readers. */}
          <MenuSubTrigger aria-label={`${t("project.completedTasks", locale)}: ${ariaValue}`} className="after:hidden">
            <MenuItemIcon>
              <ListChecksIcon />
            </MenuItemIcon>
            {t("project.completedTasks", locale)}
            <span aria-hidden="true" className="ml-auto pl-4 text-xs text-muted-foreground">
              {short}
            </span>
            <MenuItemIcon mirror className="text-muted-foreground">
              <ChevronRightIcon />
            </MenuItemIcon>
          </MenuSubTrigger>
          <MenuSubContent collisionPadding={8}>
            <MenuRadioGroup
              name="completed"
              value={override ?? "default"}
              onValueChange={(value) => void actions.setProjectPrefs(project.id, { completed: value === "default" ? null : (value) })}
            >
              <MenuGroupLabel className="text-xs font-medium tracking-wide uppercase">
                {t("completed.onlyYou", locale)}
              </MenuGroupLabel>
              <MenuRadioItem value="default" closeOnSelect>
                <MenuItemIndicator />
                {tf("completed.useDefault", { mode: defaultShort }, locale)}
              </MenuRadioItem>
              <MenuSeparator />
              {completedModes.map((m) => (
                <MenuRadioItem key={m.value} value={m.value} closeOnSelect>
                  <MenuItemIndicator />
                  {t(m.labelKey, locale)}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuSubContent>
        </MenuSub>
      )}
      {doneCount > 0 && (
        <>
          <MenuItem value="uncheck-all">
            <MenuItemIcon>
              <RotateCcwIcon />
            </MenuItemIcon>
            {t("project.uncheckAll", locale)} ({doneCount})
          </MenuItem>
          <MenuItem value="clear-completed">
            <MenuItemIcon>
              <EraserIcon />
            </MenuItemIcon>
            {t("project.clearCompleted", locale)}
          </MenuItem>
        </>
      )}
      {shared && (
        <>
          <MenuItem value="toggle-push">
            <MenuItemIcon>
              <BellRingIcon />
            </MenuItemIcon>
            {push ? t("project.pushOn", locale) : t("project.pushOff", locale)}
          </MenuItem>
          <MenuItem value="toggle-mute">
            <MenuItemIcon>{muted ? <BellIcon /> : <BellOffIcon />}</MenuItemIcon>
            {muted ? t("project.unmuteAlerts", locale) : t("project.muteAlerts", locale)}
          </MenuItem>
        </>
      )}
      <MenuSeparator />
      {/* Archive sits with the ways out of a project: leave and delete. */}
      <MenuItem value="toggle-archive">
        <MenuItemIcon>{archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}</MenuItemIcon>
        {archived ? t("project.unarchive", locale) : t("project.archive", locale)}
      </MenuItem>
      {isOwner ? (
        <>
          {project.members.length > 1 && (
            <MenuItem value="transfer-leave">
              <MenuItemIcon>
                <LogOutIcon />
              </MenuItemIcon>
              {t("project.leave", locale)}
            </MenuItem>
          )}
          <MenuItem value="delete" destructive>
            <MenuItemIcon>
              <Trash2Icon />
            </MenuItemIcon>
            {t("project.delete", locale)}
          </MenuItem>
        </>
      ) : (
        <MenuItem value="leave" destructive>
          <MenuItemIcon>
            <LogOutIcon />
          </MenuItemIcon>
          {t("project.leave", locale)}
        </MenuItem>
      )}
    </>
  );
}

/** Moves focus to the current project's heading, e.g. after the focused project went away. */
function focusCurrentHeading(): void {
  requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-list-heading]")?.focus());
}

/** Runs a `ProjectMenuItems` action. Wire it as `onAction` on the Menu. */
// Callers must not return this promise to a Menu: the menu would stay open (pending) behind the confirm dialog.
export async function runProjectAction(project: Project | undefined, value: string): Promise<void> {
  if (!project) return;
  if (value === "share" || value === "rename" || value === "settings" || value === "transfer-leave") {
    actions.openDialog(value, project.id);
    return;
  }
  if (value === "new-note") {
    await actions.createNote(project.id);
    return;
  }
  if (value === "new-link") {
    actions.openLinkComposer(project.id);
    return;
  }
  if (value === "new-image") {
    actions.openImageComposer(project.id);
    return;
  }
  if (value === "copy-markdown") {
    const mine = [...getState().tasks.values()]
      .filter((tk) => tk.projectId === project.id)
      .sort((a, b) => Number(a.done) - Number(b.done) || b.position - a.position);
    const lines = [`# ${project.name}`, ""];
    for (const tk of mine) {
      const meta: string[] = [];
      const assignee = profileOf(tk.assignedTo);
      if (assignee) meta.push(`@${assignee.username}`);
      if (tk.dueDate) meta.push(`due ${tk.dueDate}`);
      const suffix = meta.length ? ` (${meta.join(", ")})` : "";
      lines.push(`- [${tk.done ? "x" : " "}] ${tk.title}${suffix}`);
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      toast.success("Copied as Markdown");
    } catch {
      toast.error("Couldn't copy to clipboard");
    }
    return;
  }
  if (value === "toggle-push") {
    await actions.toggleProjectPush(project.id);
    return;
  }
  if (value === "toggle-mute") {
    const next = !prefsOf(project.id).muted;
    await actions.setProjectPrefs(project.id, { muted: next });
    toast.info(next ? `Muted alerts for "${project.name}"` : `Unmuted alerts for "${project.name}"`);
    return;
  }
  if (value === "toggle-archive") {
    const next = !prefsOf(project.id).archived;
    await actions.setProjectPrefs(project.id, { archived: next });
    if (next && getState().currentProjectId === project.id) {
      const fallback = [...getState().projects.values()].find((l) => l.id !== project.id && !prefsOf(l.id).archived);
      if (fallback) actions.selectProject(fallback.id);
    }
    toast.info(next ? `Archived "${project.name}"` : `Unarchived "${project.name}"`);
    return;
  }
  if (value === "uncheck-all") {
    await actions.uncheckAll(project.id);
    return;
  }
  if (value === "clear-completed") {
    const doneCount = [...getState().tasks.values()].filter((t) => t.projectId === project.id && t.done && t.id > 0).length;
    if (
      doneCount > 0 &&
      (await confirm({
        title: `Clear ${doneCount} completed ${doneCount === 1 ? "task" : "tasks"}?`,
        description:
          project.members.length > 1
            ? "Completed tasks will be removed from this project for everyone."
            : "Completed tasks will be removed from this project.",
        action: "Clear completed",
        destructive: true,
      }))
    ) {
      await actions.clearCompleted(project.id);
    }
    return;
  }
  const { user, currentProjectId } = getState();
  const wasCurrent = project.id === currentProjectId;
  const shared = project.members.length > 1;
  let done = false;

  if (value === "delete" && (await confirm({
    title: `Delete "${project.name}"?`,
    description: shared
      ? "The project and its tasks will be deleted for everyone it's shared with."
      : "The project and all its tasks will be deleted.",
    action: "Delete project",
    destructive: true,
  }))) {
    done = await actions.deleteProject(project.id).then(() => true, (err: Error) => (toast.error(err.message), false));
  }
  if (value === "leave" && user && (await confirm({
    title: `Leave "${project.name}"?`,
    description: "You'll lose access until someone shares it with you again.",
    action: "Leave project",
    destructive: true,
  }))) {
    done = await actions.removeMember(project.id, user.id).then(() => true, (err: Error) => (toast.error(err.message), false));
  }
  // The project (and maybe the row or heading that had focus) is gone.
  if (done && (wasCurrent || document.activeElement === document.body)) focusCurrentHeading();
}
