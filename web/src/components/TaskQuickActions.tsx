import { Menu, MenuContent, MenuItem, MenuItemIcon, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { BellIcon, CalendarIcon, CheckIcon, FileTextIcon, FlagIcon, FolderInputIcon, RepeatIcon, UserPlusIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { AssigneeMenuItem } from "@/components/AssigneeMenuItem";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { UserAvatar } from "@/components/ui/user-avatar";
import { formatDueDateTime } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { displayName, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { formatRecurrenceSummary } from "../../../shared/recurrence.ts";
import type { Task } from "../../../shared/types.ts";

// Same look as the row's metadata line (plain 12px text, 12px icons, no box), so the hover chips read as
// that line made clickable, at exactly its height. The resets undo the kit's default button chrome on menu triggers.
const chip =
  "group/chip inline-flex h-auto min-h-0 cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent px-0.5 py-0 text-[12px] leading-snug font-normal whitespace-nowrap text-muted-foreground shadow-none transition-colors outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-open:text-foreground [&_svg]:size-3";

// Every chip's text sits in this span and is underlined from here: an underline set on the chip itself
// doesn't reach text inside an inline-flex child (the menu chips' labels), so hover looked different per chip.
const chipLabel = "inline-flex items-center gap-1 group-hover/chip:underline group-data-open/chip:underline";

/** One toolbar button that opens a small menu; picking an item runs the same action as the ⋯ menu. */
function ActionMenu({
  icon,
  label,
  className,
  onAction,
  children,
}: {
  icon: ReactNode;
  label: ReactNode;
  className?: string;
  onAction: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <Menu presentation="auto" onAction={onAction}>
      <MenuTrigger tabIndex={-1} className={cn(chip, className)}>
        {icon}
        <span className={chipLabel}>{label}</span>
      </MenuTrigger>
      <MenuContent align="start" collisionPadding={8}>
        {children}
      </MenuContent>
    </Menu>
  );
}

/**
 * Desktop hover chips beside the task title: the ⋯ menu's actions, showing the current date,
 * priority and assignee when set.
 * Values match the task menu's (`due:*`, `prio:*`, `move:*`, `notes`). Assign (the avatar circle) and
 * delete live beside ⋯ in TaskItem's right-hand column.
 */
export function TaskQuickActions({ task, onAction }: { task: Task; onAction: (value: string) => void }) {
  const locale = useLocale();
  const { projects } = useStore();
  const members = projects.get(task.projectId)?.members ?? [];
  const moveTargets = [...projects.values()].filter((l) => l.id !== task.projectId);
  // Chips show the task's current value when it has one; set ones stay visible without hover.
  const due = task.dueDate ? formatDueDateTime(task.dueDate, task.dueTime, locale) : null;
  const hasReminder = task.reminders.some((r) => r.sentAt === null);
  const prioName =
    task.priority === 3 ? t("prio.high", locale) : task.priority === 2 ? t("prio.medium", locale) : t("prio.low", locale);

  return (
    <div
      role="toolbar"
      aria-label={task.title}
      className="flex flex-wrap items-center gap-x-2.5 gap-y-1 py-px"
    >
      <ActionMenu
        icon={<CalendarIcon />}
        label={
          <>
            {due ? due.label : task.recurrence ? formatRecurrenceSummary(task.recurrence, locale) : t("task.dueDate", locale)}
            {hasReminder && <BellIcon aria-label={t("reminder.label", locale)} className="opacity-85" />}
            {task.recurrence && <RepeatIcon aria-label={t("repeat.label", locale)} className="opacity-85" />}
          </>
        }
        className={cn(
          due?.tone === "overdue" && "font-medium text-destructive hover:text-destructive",
          due?.tone === "today" && "font-medium text-[var(--app-tint)] hover:text-[var(--app-tint)]",
        )}
        onAction={onAction}
      >
        <MenuItem value="due:today">{t("task.dueToday", locale)}</MenuItem>
        <MenuItem value="due:tomorrow">{t("task.dueTomorrow", locale)}</MenuItem>
        <MenuItem value="due:next-week">{t("task.dueNextWeek", locale)}</MenuItem>
        <MenuItem value="due:pick">{t("task.duePick", locale)}</MenuItem>
        {task.dueDate && (
          <>
            <MenuSeparator />
            <MenuItem value="due:clear">
              <MenuItemIcon>
                <XIcon />
              </MenuItemIcon>
              {t("task.dueClear", locale)}
            </MenuItem>
          </>
        )}
      </ActionMenu>

      <ActionMenu
        icon={<FlagIcon className={cn(task.priority > 0 && "fill-current")} />}
        label={task.priority > 0 ? prioName : t("prio.label", locale)}
        className={cn(
          task.priority === 3 && "text-[var(--project-red)] hover:text-[var(--project-red)]",
          task.priority === 2 && "text-[var(--project-orange)] hover:text-[var(--project-orange)]",
          task.priority === 1 && "text-[var(--project-blue)] hover:text-[var(--project-blue)]",
        )}
        onAction={onAction}
      >
        <MenuItem value="prio:3" className="text-[var(--project-red)]">
          !!! {t("prio.high", locale)}
          {task.priority === 3 && <CheckIcon aria-hidden="true" className="ml-auto size-3.5" />}
        </MenuItem>
        <MenuItem value="prio:2" className="text-[var(--project-orange)]">
          !! {t("prio.medium", locale)}
          {task.priority === 2 && <CheckIcon aria-hidden="true" className="ml-auto size-3.5" />}
        </MenuItem>
        <MenuItem value="prio:1" className="text-[var(--project-blue)]">
          ! {t("prio.low", locale)}
          {task.priority === 1 && <CheckIcon aria-hidden="true" className="ml-auto size-3.5" />}
        </MenuItem>
        {task.priority > 0 && (
          <>
            <MenuSeparator />
            <MenuItem value="prio:0">
              <MenuItemIcon>
                <XIcon />
              </MenuItemIcon>
              {t("prio.none", locale)}
            </MenuItem>
          </>
        )}
      </ActionMenu>

      {moveTargets.length > 0 && (
        <ActionMenu icon={<FolderInputIcon />} label={t("task.moveTo", locale)} onAction={onAction}>
          {moveTargets.map((target) => (
            <MenuItem key={target.id} value={`move:${target.id}`}>
              <MenuItemIcon>
                <ProjectGlyph project={target} />
              </MenuItemIcon>
              {target.name}
            </MenuItem>
          ))}
        </ActionMenu>
      )}

      <button type="button" tabIndex={-1} className={chip} onClick={() => onAction("notes")}>
        <FileTextIcon />
        <span className={chipLabel}>{task.noteId !== null ? t("notes.open", locale) : t("notes.createForTask", locale)}</span>
      </button>
    </div>
  );
}

/**
 * The row's assignee circle as the "Assign to" menu (desktop, shared projects): the usual avatar when
 * assigned, a dashed add-person circle when not. Same values as the task menu (`assign:*`).
 */
export function TaskAssignButton({
  task,
  onAction,
  className,
}: {
  task: Task;
  onAction: (value: string) => void;
  className?: string;
}) {
  const locale = useLocale();
  const { projects } = useStore();
  const members = projects.get(task.projectId)?.members ?? [];
  const assignee = task.assignedTo !== null ? members.find((m) => m.id === task.assignedTo) : undefined;
  const label = assignee ? `${t("task.assignTo", locale)}: ${displayName(assignee)}` : t("task.assignTo", locale);

  return (
    <Menu presentation="auto" onAction={onAction}>
      <MenuTrigger
        tabIndex={-1}
        aria-label={label}
        title={label}
        className={cn(
          // No fill behind the avatar (it would hide under it); the avatar itself answers hover/open below.
          "ios-row-menu-btn group/assign size-7 cursor-pointer items-center justify-center rounded-full outline-none hover:bg-transparent! focus-visible:ring-2 focus-visible:ring-ring data-open:bg-transparent!",
          className,
        )}
      >
        {task.assignedTo !== null ? (
          <UserAvatar
            user={assignee}
            size="xs"
            className={cn(
              "ring-1 ring-border transition-shadow duration-150 group-hover/assign:ring-foreground/60 group-data-open/assign:ring-[var(--app-tint)]",
              !assignee && "opacity-60",
            )}
          />
        ) : (
          <span className="flex size-6 items-center justify-center rounded-full border border-dashed border-muted-foreground/45 text-muted-foreground transition-colors duration-150 group-hover/assign:border-foreground/60 group-hover/assign:text-foreground group-data-open/assign:border-[var(--app-tint)] group-data-open/assign:text-[var(--app-tint)]">
            <UserPlusIcon aria-hidden="true" className="size-3.5" />
          </span>
        )}
      </MenuTrigger>
      <MenuContent align="end" collisionPadding={8}>
        {members.map((m) => (
          <AssigneeMenuItem key={m.id} member={m} checked={task.assignedTo === m.id} />
        ))}
        {task.assignedTo !== null && (
          <>
            <MenuSeparator />
            <MenuItem value="assign:clear">
              <MenuItemIcon>
                <XIcon />
              </MenuItemIcon>
              {t("task.unassign", locale)}
            </MenuItem>
          </>
        )}
      </MenuContent>
    </Menu>
  );
}
