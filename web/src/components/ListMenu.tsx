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
import { DEFAULT_COMPLETED_MODE, type CompletedMode, type List } from "../../../shared/types.ts";

/** How each completed-tasks mode is named: in the submenu, and as the sub-trigger's value. */
export const completedModes: { value: CompletedMode; labelKey: I18nKey; shortKey: I18nKey }[] = [
  { value: "section", labelKey: "completed.section", shortKey: "completed.sectionShort" },
  { value: "inline", labelKey: "completed.inline", shortKey: "completed.inlineShort" },
  { value: "hide", labelKey: "completed.hide", shortKey: "completed.hideShort" },
];

/** The actions for one list. Used by the list header's ⋯ menu and the sidebar's context menu. */
export function ListMenuItems({ list }: { list: List }) {
  const { user, tasks } = useStore(); // also re-renders when prefs change
  const locale = useLocale();
  const prefs = prefsOf(list.id);
  const override = prefs.completed ?? null;
  const defaultMode = user?.defaultCompleted ?? DEFAULT_COMPLETED_MODE;
  const muted = Boolean(prefs.muted);
  const archived = Boolean(prefs.archived);
  const push = Boolean(prefs.push);
  const defaultShort = t(completedModes.find((m) => m.value === defaultMode)!.shortKey, locale);
  const short = override ? t(completedModes.find((m) => m.value === override)!.shortKey, locale) : t("completed.default", locale);
  const ariaValue = override ? short : tf("completed.useDefault", { mode: defaultShort }, locale);
  const isOwner = list.ownerId === user?.id;
  const shared = list.members.length > 1;
  let doneCount = 0;
  for (const tk of tasks.values()) if (tk.listId === list.id && tk.done && tk.id > 0) doneCount++;

  return (
    <>
      <MenuItem value="share">
        <MenuItemIcon>
          <UserPlusIcon />
        </MenuItemIcon>
        {t("list.share", locale)}…
      </MenuItem>
      <MenuItem value="rename">
        <MenuItemIcon>
          <PencilIcon />
        </MenuItemIcon>
        {t("list.rename", locale)}
      </MenuItem>
      <MenuItem value="settings">
        <MenuItemIcon>
          <Settings2Icon />
        </MenuItemIcon>
        {t("list.settings", locale)}
      </MenuItem>
      <MenuItem value="copy-markdown">
        <MenuItemIcon>
          <ClipboardCopyIcon />
        </MenuItemIcon>
        {t("list.copyMarkdown", locale)}
      </MenuItem>
      <MenuSeparator />
      <MenuSub>
        {/* The value text is aria-hidden so typeahead matches "Completed tasks" only; aria-label keeps it for screen readers. */}
        <MenuSubTrigger aria-label={`${t("list.completedTasks", locale)}: ${ariaValue}`} className="after:hidden">
          <MenuItemIcon>
            <ListChecksIcon />
          </MenuItemIcon>
          {t("list.completedTasks", locale)}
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
            onValueChange={(value) => void actions.setListPrefs(list.id, { completed: value === "default" ? null : (value as CompletedMode) })}
          >
            <MenuGroupLabel className="text-[0.6875rem] font-medium tracking-wide uppercase">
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
      {doneCount > 0 && (
        <>
          <MenuItem value="uncheck-all">
            <MenuItemIcon>
              <RotateCcwIcon />
            </MenuItemIcon>
            {t("list.uncheckAll", locale)} ({doneCount})
          </MenuItem>
          <MenuItem value="clear-completed">
            <MenuItemIcon>
              <EraserIcon />
            </MenuItemIcon>
            {t("list.clearCompleted", locale)}
          </MenuItem>
        </>
      )}
      {shared && (
        <>
          <MenuItem value="toggle-push">
            <MenuItemIcon>
              <BellRingIcon />
            </MenuItemIcon>
            {push ? t("list.pushOn", locale) : t("list.pushOff", locale)}
          </MenuItem>
          <MenuItem value="toggle-mute">
            <MenuItemIcon>{muted ? <BellIcon /> : <BellOffIcon />}</MenuItemIcon>
            {muted ? t("list.unmuteAlerts", locale) : t("list.muteAlerts", locale)}
          </MenuItem>
        </>
      )}
      <MenuItem value="toggle-archive">
        <MenuItemIcon>{archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}</MenuItemIcon>
        {archived ? t("list.unarchive", locale) : t("list.archive", locale)}
      </MenuItem>
      <MenuSeparator />
      {isOwner ? (
        <>
          {list.members.length > 1 && (
            <MenuItem value="transfer-leave">
              <MenuItemIcon>
                <LogOutIcon />
              </MenuItemIcon>
              {t("list.leave", locale)}
            </MenuItem>
          )}
          <MenuItem value="delete" destructive>
            <MenuItemIcon>
              <Trash2Icon />
            </MenuItemIcon>
            {t("list.delete", locale)}
          </MenuItem>
        </>
      ) : (
        <MenuItem value="leave" destructive>
          <MenuItemIcon>
            <LogOutIcon />
          </MenuItemIcon>
          {t("list.leave", locale)}
        </MenuItem>
      )}
    </>
  );
}

/** Moves focus to the current list's heading, e.g. after the focused list went away. */
function focusCurrentHeading(): void {
  requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-list-heading]")?.focus());
}

/** Runs a `ListMenuItems` action. Wire it as `onAction` on the Menu. */
// Callers must not return this promise to a Menu: the menu would stay open (pending) behind the confirm dialog.
export async function runListAction(list: List | undefined, value: string): Promise<void> {
  if (!list) return;
  if (value === "share" || value === "rename" || value === "settings" || value === "transfer-leave") {
    actions.openDialog(value, list.id);
    return;
  }
  if (value === "copy-markdown") {
    const mine = [...getState().tasks.values()]
      .filter((tk) => tk.listId === list.id)
      .sort((a, b) => Number(a.done) - Number(b.done) || b.position - a.position);
    const lines = [`# ${list.name}`, ""];
    for (const tk of mine) {
      const meta: string[] = [];
      const assignee = profileOf(tk.assignedTo);
      if (assignee) meta.push(`@${assignee.username}`);
      if (tk.dueDate) meta.push(`due ${tk.dueDate}`);
      const suffix = meta.length ? ` (${meta.join(", ")})` : "";
      lines.push(`- [${tk.done ? "x" : " "}] ${tk.title}${suffix}`);
      if (tk.notes) {
        for (const nLine of tk.notes.split(/\r?\n/)) lines.push(`  ${nLine}`);
      }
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
    await actions.toggleListPush(list.id);
    return;
  }
  if (value === "toggle-mute") {
    const next = !prefsOf(list.id).muted;
    await actions.setListPrefs(list.id, { muted: next });
    toast.info(next ? `Muted alerts for "${list.name}"` : `Unmuted alerts for "${list.name}"`);
    return;
  }
  if (value === "toggle-archive") {
    const next = !prefsOf(list.id).archived;
    await actions.setListPrefs(list.id, { archived: next });
    if (next && getState().currentListId === list.id) {
      const fallback = [...getState().lists.values()].find((l) => l.id !== list.id && !prefsOf(l.id).archived);
      if (fallback) actions.selectList(fallback.id);
    }
    toast.info(next ? `Archived "${list.name}"` : `Unarchived "${list.name}"`);
    return;
  }
  if (value === "uncheck-all") {
    await actions.uncheckAll(list.id);
    return;
  }
  if (value === "clear-completed") {
    const doneCount = [...getState().tasks.values()].filter((t) => t.listId === list.id && t.done && t.id > 0).length;
    if (
      doneCount > 0 &&
      (await confirm({
        title: `Clear ${doneCount} completed ${doneCount === 1 ? "task" : "tasks"}?`,
        description:
          list.members.length > 1
            ? "Completed tasks will be removed from this list for everyone."
            : "Completed tasks will be removed from this list.",
        action: "Clear completed",
        destructive: true,
      }))
    ) {
      await actions.clearCompleted(list.id);
    }
    return;
  }
  const { user, currentListId } = getState();
  const wasCurrent = list.id === currentListId;
  const shared = list.members.length > 1;
  let done = false;

  if (value === "delete" && (await confirm({
    title: `Delete "${list.name}"?`,
    description: shared
      ? "The list and its tasks will be deleted for everyone it's shared with."
      : "The list and all its tasks will be deleted.",
    action: "Delete list",
    destructive: true,
  }))) {
    done = await actions.deleteList(list.id).then(() => true, (err: Error) => (toast.error(err.message), false));
  }
  if (value === "leave" && user && (await confirm({
    title: `Leave "${list.name}"?`,
    description: "You'll lose access until someone shares it with you again.",
    action: "Leave list",
    destructive: true,
  }))) {
    done = await actions.removeMember(list.id, user.id).then(() => true, (err: Error) => (toast.error(err.message), false));
  }
  // The list (and maybe the row or heading that had focus) is gone.
  if (done && (wasCurrent || document.activeElement === document.body)) focusCurrentHeading();
}
