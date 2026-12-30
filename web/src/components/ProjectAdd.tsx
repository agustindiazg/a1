import { Menu, MenuContent, MenuItem, MenuItemIcon, MenuTrigger } from "@ui-sdk/react/menu";
import { CircleCheckIcon, ImageIcon, LinkIcon, NotebookTextIcon, PlusIcon, type LucideIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { runProjectAction } from "@/components/ProjectMenu";
import { t, useLocale, type I18nKey } from "@/lib/i18n";
import { actions } from "@/lib/store";
import type { Project } from "../../../shared/types.ts";

/** Everything a project can hold, in the order it is offered. The values are `runProjectAction` ones, plus the task. */
const KINDS: { value: string; icon: LucideIcon; label: I18nKey; hint: I18nKey }[] = [
  { value: "new-task", icon: CircleCheckIcon, label: "add.task", hint: "add.taskHint" },
  { value: "new-note", icon: NotebookTextIcon, label: "add.note", hint: "add.noteHint" },
  { value: "new-link", icon: LinkIcon, label: "add.link", hint: "add.linkHint" },
  { value: "new-image", icon: ImageIcon, label: "add.image", hint: "add.imageHint" },
];

type AddProps = {
  project: Project;
  /** Opens the new-task form. */
  onTask: () => void;
};

function add(value: string, { project, onTask }: AddProps): void {
  if (value === "new-task") onTask();
  else void runProjectAction(project, value);
}

function AddItems() {
  const locale = useLocale();
  return KINDS.map(({ value, icon: Icon, label }) => (
    <MenuItem key={value} value={value} label={t(label, locale)}>
      <MenuItemIcon><Icon /></MenuItemIcon>
      {t(label, locale)}
      {value === "new-task" && (
        <kbd aria-hidden="true" className="ml-auto hidden rounded border bg-muted px-1 font-mono text-xs text-muted-foreground md:inline">N</kbd>
      )}
    </MenuItem>
  ));
}

/** The header's "+ Add": the one place to create anything in a project. */
export function AddMenu(target: AddProps) {
  const locale = useLocale();
  return (
    <Menu presentation="auto" onAction={(value) => add(value, target)}>
      <MenuTrigger className={buttonVariants({ size: "sm", className: "gap-1" })}>
        <PlusIcon aria-hidden="true" />
        <span>{t("add.button", locale)}</span>
      </MenuTrigger>
      <MenuContent align="end" collisionPadding={8} className="min-w-44"><AddItems /></MenuContent>
    </Menu>
  );
}

/** The same menu on phones, from the round + beside the dock. */
export function AddFab({ project }: { project: Project }) {
  const locale = useLocale();
  return (
    <Menu presentation="auto" onAction={(value) => add(value, { project, onTask: () => actions.setCaptureOpen(true) })}>
      <MenuTrigger aria-label={t("add.button", locale)} className="mobile-glass-fab liquid-glass">
        <PlusIcon aria-hidden="true" />
      </MenuTrigger>
      {/* The dock lets touches through around its buttons, and the menu would inherit that. */}
      <MenuContent side="top" align="end" sideOffset={12} collisionPadding={16} className="pointer-events-auto min-w-52"><AddItems /></MenuContent>
    </Menu>
  );
}

/** What a project with nothing in it shows: the same choices, in full. */
export function EmptyProject(target: AddProps) {
  const locale = useLocale();
  return (
    <section className="flex flex-col gap-3 md:pt-2" aria-labelledby="empty-project">
      <h2 id="empty-project" className="text-sm text-muted-foreground">{t("add.prompt", locale)}</h2>
      <div className="grid grid-cols-2 gap-2 md:gap-3 lg:grid-cols-4">
        {KINDS.map(({ value, icon: Icon, label, hint }) => (
          <button
            key={value} type="button" onClick={() => add(value, target)}
            className="flex min-w-0 flex-col items-start gap-3 rounded-2xl bg-[var(--app-surface)] p-4 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-muted/60 md:rounded-xl md:border md:hover:bg-muted/40"
          >
            <span aria-hidden="true" className="inline-flex size-9 items-center justify-center rounded-lg bg-muted text-muted-foreground">
              <Icon className="size-4.5" />
            </span>
            <span className="flex min-w-0 flex-col gap-1">
              <span className="text-base font-medium md:text-sm">{t(label, locale)}</span>
              <span className="text-sm leading-snug text-muted-foreground md:text-xs">{t(hint, locale)}</span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
