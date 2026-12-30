import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { Input } from "@ui-sdk/react/input";
import {
  ArchiveIcon,
  CalendarDaysIcon,
  CalendarIcon,
  CheckCircle2Icon,
  CircleIcon,
  InboxIcon,
  FilePlusIcon,
  FileTextIcon,
  KeyboardIcon,
  LanguagesIcon,
  ListTodoIcon,
  ImageIcon,
  ImagePlusIcon,
  LinkIcon,
  Link2Icon,
  MonitorIcon,
  MoonIcon,
  Rows3Icon,
  SearchIcon,
  SettingsIcon,
  SunIcon,
  UserCheckIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { setLocale, t, useLocale } from "@/lib/i18n";
import { actions, prefsOf, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

type PaletteItem = {
  id: string;
  group: "Views" | "Projects" | "Notes" | "Tasks" | "Actions";
  label: string;
  meta?: string;
  icon: LucideIcon;
  /** Replaces `icon`: a project's emoji or tinted icon. Decorative, like `icon`. */
  glyph?: ReactNode;
  /** Decorative prefix for `meta`, e.g. the task's project emoji. */
  metaGlyph?: ReactNode;
  dim?: boolean;
  run: () => void;
};

export function CommandPalette() {
  const { commandOpen, projects, tasks, notes, theme, density } = useStore();
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (commandOpen) {
      setQuery("");
      setActiveIndex(0);
    }
  }, [commandOpen]);

  const hasSharedProject = useMemo(() => [...projects.values()].some((l) => l.members.length > 1), [projects]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out: PaletteItem[] = [];

    const matches = (haystack: string) => !q || haystack.toLowerCase().includes(q);

    // Smart views
    if (matches("today hoy due overdue vencidas")) {
      out.push({
        id: "view:today",
        group: "Views",
        label: t("nav.today", locale),
        icon: CalendarIcon,
        run: () => actions.selectView("today"),
      });
    }
    if (matches("upcoming proximos próximos week semana schedule")) {
      out.push({
        id: "view:upcoming",
        group: "Views",
        label: t("nav.upcoming", locale),
        icon: CalendarDaysIcon,
        run: () => actions.selectView("upcoming"),
      });
    }
    if (matches("all todas todo everything unified unificada")) {
      out.push({
        id: "view:all",
        group: "Views",
        label: t("nav.all", locale),
        icon: InboxIcon,
        run: () => actions.selectView("all"),
      });
    }
    if (hasSharedProject && matches("assigned asignadas to me mine")) {
      out.push({
        id: "view:assigned",
        group: "Views",
        label: t("nav.assigned", locale),
        icon: UserCheckIcon,
        run: () => actions.selectView("assigned"),
      });
    }

    if (matches("notes notas pages páginas docs")) {
      out.push({ id: "view:notes", group: "Views", label: t("nav.notes", locale), icon: FileTextIcon, run: () => actions.selectView("notes") });
    }

    if (matches("links enlaces")) {
      out.push({ id: "view:links", group: "Views", label: t("nav.links", locale), icon: LinkIcon, run: () => actions.selectView("links") });
    }

    if (matches("images imágenes imagenes pictures fotos")) {
      out.push({ id: "view:images", group: "Views", label: t("nav.images", locale), icon: ImageIcon, run: () => actions.selectView("images") });
    }

    // Projects
    for (const l of projects.values()) {
      const archived = Boolean(prefsOf(l.id).archived);
      if (matches(`${l.name} ${archived ? "archived" : ""}`)) {
        out.push({
          id: `project:${l.id}`,
          group: "Projects",
          label: l.name,
          meta: archived ? "Archived" : l.members.length > 1 ? `${l.members.length} members` : undefined,
          icon: archived ? ArchiveIcon : l.members.length > 1 ? UsersIcon : ListTodoIcon,
          glyph: archived ? undefined : <ProjectGlyph project={l} />,
          dim: archived,
          run: () => actions.selectProject(l.id),
        });
      }
    }

    // Notes, by title (the Notes view searches their text too)
    if (q) {
      const noteMatches = [...notes.values()].filter((n) => matches(n.title)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8);
      for (const n of noteMatches) {
        const parent = n.projectId !== null ? projects.get(n.projectId) : undefined;
        out.push({
          id: `note:${n.id}`,
          group: "Notes",
          label: n.title,
          meta: parent?.name ?? t("notes.private", locale),
          icon: FileTextIcon,
          glyph: n.icon ? <span aria-hidden="true">{n.icon}</span> : undefined,
          run: () => actions.openNote(n.id),
        });
      }
    }

    // Tasks (show matching tasks when searching, or top open tasks if query is given)
    if (q) {
      const taskMatches = [...tasks.values()]
        .filter((t) => {
          const prioStr = t.priority === 3 ? "p1 alta high !!!" : t.priority === 2 ? "p2 media medium !!" : t.priority === 1 ? "p3 baja low !" : "";
          const subStr = t.subtasks.map((s) => s.title).join(" ");
          return matches(`${t.title} ${prioStr} ${subStr}`);
        })
        .sort((a, b) => Number(a.done) - Number(b.done) || b.priority - a.priority || b.updatedAt - a.updatedAt)
        .slice(0, 12);
      for (const t of taskMatches) {
        const parent = projects.get(t.projectId);
        out.push({
          id: `task:${t.id}`,
          group: "Tasks",
          label: t.title,
          meta: parent?.name,
          metaGlyph: parent && (parent.icon || parent.color) ? <ProjectGlyph project={parent} size="sm" fallback={null} /> : undefined,
          icon: t.done ? CheckCircle2Icon : CircleIcon,
          dim: t.done,
          run: () => actions.jumpToTask(t.id),
        });
      }
    }

    // Quick actions
    if (matches("new link save link nuevo link guardar link nuevo enlace guardar enlace")) {
      out.push({ id: "act:new-link", group: "Actions", label: t("links.new", locale), icon: Link2Icon, run: () => actions.openLinkComposer() });
    }
    if (matches("new image save image nueva imagen guardar imagen foto picture")) {
      out.push({ id: "act:new-image", group: "Actions", label: t("images.new", locale), icon: ImagePlusIcon, run: () => actions.openImageComposer() });
    }
    const quickActions: PaletteItem[] = [
      {
        id: "act:new-note",
        group: "Actions",
        label: t("notes.new", locale),
        icon: FilePlusIcon,
        run: () => void actions.createNote(null),
      },
      {
        id: "act:theme-light",
        group: "Actions",
        label: "Theme: Light",
        meta: theme === "light" ? "Active" : undefined,
        icon: SunIcon,
        run: () => actions.setTheme("light"),
      },
      {
        id: "act:theme-dark",
        group: "Actions",
        label: "Theme: Dark",
        meta: theme === "dark" ? "Active" : undefined,
        icon: MoonIcon,
        run: () => actions.setTheme("dark"),
      },
      {
        id: "act:theme-system",
        group: "Actions",
        label: "Theme: System",
        meta: theme === "system" ? "Active" : undefined,
        icon: MonitorIcon,
        run: () => actions.setTheme("system"),
      },
      {
        id: "act:density",
        group: "Actions",
        label: density === "compact" ? "Density: Comfortable" : "Density: Compact",
        icon: Rows3Icon,
        run: () => actions.setDensity(density === "compact" ? "comfortable" : "compact"),
      },
      {
        id: "act:lang",
        group: "Actions",
        label: locale === "es" ? "Language: English" : "Idioma: Español",
        icon: LanguagesIcon,
        run: () => setLocale(locale === "es" ? "en" : "es"),
      },
      {
        id: "act:settings",
        group: "Actions",
        label: t("settings.title", locale),
        icon: SettingsIcon,
        run: () => actions.openSettings(),
      },
      {
        id: "act:tokens",
        group: "Actions",
        label: t("settings.tokens", locale),
        icon: SettingsIcon,
        run: () => actions.openSettings("tokens"),
      },
      {
        id: "act:shortcuts",
        group: "Actions",
        label: "Keyboard shortcuts",
        meta: "?",
        icon: KeyboardIcon,
        run: () => actions.setShortcutsOpen(true),
      },
    ];
    for (const a of quickActions) {
      if (matches(a.label)) out.push(a);
    }

    return out;
  }, [query, projects, tasks, notes, hasSharedProject, theme, density, locale]);

  const clampedIndex = Math.min(activeIndex, Math.max(0, results.length - 1));

  function execute(item: PaletteItem | undefined) {
    if (!item) return;
    actions.setCommandOpen(false);
    item.run();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((i) => (results.length ? (i + 1) % results.length : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((i) => (results.length ? (i - 1 + results.length) % results.length : 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      execute(results[clampedIndex]);
    }
  }

  // Group results preserving order for section headers.
  let lastGroup: PaletteItem["group"] | null = null;

  return (
    <Dialog open={commandOpen} onOpenChange={(next) => actions.setCommandOpen(next)}>
      <DialogBackdrop />
      <DialogContent className="max-w-lg gap-0 overflow-hidden p-0">
        <DialogTitle className="sr-only">Search projects, tasks, and actions</DialogTitle>
        <div className="relative border-b">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.currentTarget.value);
              setActiveIndex(0);
            }}
            onKeyDown={onKeyDown}
            placeholder={t("search.placeholder", locale)}
            aria-label={t("nav.searchShort", locale)}
            className="h-12 w-full rounded-none border-0 bg-transparent pl-8 pr-4 text-base shadow-none outline-none focus:outline-none focus-visible:ring-0 focus-visible:outline-none focus-visible:shadow-none sm:text-sm"
          />
        </div>

        <div className="max-h-80 overflow-y-auto p-2" role="listbox" aria-label="Search results">
          {results.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">{t("search.empty", locale)}</p>
          ) : (
            results.map((item, idx) => {
              const showHeader = item.group !== lastGroup;
              lastGroup = item.group;
              const Icon = item.icon;
              const selected = idx === clampedIndex;
              const groupLabel =
                item.group === "Views"
                  ? t("search.groupViews", locale)
                  : item.group === "Projects"
                    ? t("search.groupProjects", locale)
                    : item.group === "Notes"
                      ? t("nav.notes", locale)
                    : item.group === "Tasks"
                      ? t("search.groupTasks", locale)
                      : t("search.groupActions", locale);
              return (
                <div key={item.id}>
                  {showHeader && (
                    <div className="px-2 pt-2 pb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      {groupLabel}
                    </div>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => execute(item)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm transition-colors",
                      selected && "bg-muted",
                      item.dim && "text-muted-foreground",
                    )}
                  >
                    {item.glyph ?? <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
                    <span className={cn("min-w-0 flex-1 truncate", item.group === "Tasks" && item.dim && "line-through")}>
                      {item.label}
                    </span>
                    {item.meta && (
                      <span className="flex max-w-[40%] shrink-0 items-center gap-1 text-xs text-muted-foreground">
                        {item.metaGlyph}
                        <span className="truncate">{item.meta}</span>
                      </span>
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
