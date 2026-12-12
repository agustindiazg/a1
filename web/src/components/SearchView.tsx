import { useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArchiveIcon,
  CalendarDaysIcon,
  CalendarIcon,
  CheckCircle2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleIcon,
  InboxIcon,
  LanguagesIcon,
  ListTodoIcon,
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  Rows3Icon,
  SearchIcon,
  SettingsIcon,
  SunIcon,
  UserCheckIcon,
  UserRoundIcon,
  UsersIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { ConnectionBadge } from "@/components/Sidebar";
import { setLocale, t, useLocale } from "@/lib/i18n";
import { actions, displayName, prefsOf, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

type SearchResult = {
  id: string;
  group: "tasks" | "projects" | "views" | "actions";
  label: string;
  meta?: string;
  icon: LucideIcon;
  glyph?: ReactNode;
  metaGlyph?: ReactNode;
  dim?: boolean;
  run: () => void;
};

/** Full-page Search view (primary Search experience on mobile so Search is never a modal). */
export function SearchView() {
  const { projects, tasks, theme, density, user, status, pendingOps } = useStore();
  const locale = useLocale();
  const es = locale === "es";
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const hasSharedProject = useMemo(() => [...projects.values()].some((l) => l.members.length > 1), [projects]);

  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = (haystack: string) => !q || haystack.toLowerCase().includes(q);

    const taskResults: SearchResult[] = [];
    if (q) {
      const matched = [...tasks.values()]
        .filter((task) => {
          const subText = (task.subtasks ?? []).map((s) => s.title).join(" ");
          const prioText =
            task.priority === 3
              ? "p1 !!! alta high"
              : task.priority === 2
                ? "p2 !! media medium"
                : task.priority === 1
                  ? "p3 ! baja low"
                  : "";
          return matches(`${task.title} ${subText} ${prioText}`);
        })
        .sort((a, b) => Number(a.done) - Number(b.done) || b.updatedAt - a.updatedAt)
        .slice(0, 20);
      for (const task of matched) {
        const parent = projects.get(task.projectId);
        taskResults.push({
          id: `task:${task.id}`,
          group: "tasks",
          label: task.title,
          meta: parent?.name,
          metaGlyph: parent && (parent.icon || parent.color) ? <ProjectGlyph project={parent} size="sm" fallback={null} /> : undefined,
          icon: task.done ? CheckCircle2Icon : CircleIcon,
          dim: task.done,
          run: () => actions.jumpToTask(task.id),
        });
      }
    }

    const projectResults: SearchResult[] = [];
    for (const l of projects.values()) {
      const archived = Boolean(prefsOf(l.id).archived);
      if (matches(`${l.name} ${archived ? "archived archivado archivada" : ""}`)) {
        projectResults.push({
          id: `project:${l.id}`,
          group: "projects",
          label: l.name,
          meta: archived
            ? t("nav.archived", locale)
            : l.members.length > 1
              ? es
                ? `${l.members.length} personas`
                : `${l.members.length} members`
              : undefined,
          icon: archived ? ArchiveIcon : l.members.length > 1 ? UsersIcon : ListTodoIcon,
          glyph: archived ? undefined : <ProjectGlyph project={l} />,
          dim: archived,
          run: () => actions.selectProject(l.id),
        });
      }
    }

    const viewResults: SearchResult[] = [];
    if (matches("today hoy due overdue vencidas")) {
      viewResults.push({
        id: "view:today",
        group: "views",
        label: t("nav.today", locale),
        icon: CalendarIcon,
        run: () => actions.selectView("today"),
      });
    }
    if (matches("upcoming proximos próximos week semana")) {
      viewResults.push({
        id: "view:upcoming",
        group: "views",
        label: t("nav.upcoming", locale),
        icon: CalendarDaysIcon,
        run: () => actions.selectView("upcoming"),
      });
    }
    if (matches("all todas todo everything unified unificada")) {
      viewResults.push({
        id: "view:all",
        group: "views",
        label: t("nav.all", locale),
        icon: InboxIcon,
        run: () => actions.selectView("all"),
      });
    }
    if (hasSharedProject && matches("assigned asignadas to me mine")) {
      viewResults.push({
        id: "view:assigned",
        group: "views",
        label: t("nav.assigned", locale),
        icon: UserCheckIcon,
        run: () => actions.selectView("assigned"),
      });
    }

    const actionCandidates: SearchResult[] = [
      {
        id: "act:theme-light",
        group: "actions",
        label: `${t("account.theme", locale)}: ${t("theme.light", locale)}`,
        meta: theme === "light" ? (es ? "Activo" : "Active") : undefined,
        icon: SunIcon,
        run: () => actions.setTheme("light"),
      },
      {
        id: "act:theme-dark",
        group: "actions",
        label: `${t("account.theme", locale)}: ${t("theme.dark", locale)}`,
        meta: theme === "dark" ? (es ? "Activo" : "Active") : undefined,
        icon: MoonIcon,
        run: () => actions.setTheme("dark"),
      },
      {
        id: "act:theme-system",
        group: "actions",
        label: `${t("account.theme", locale)}: ${t("theme.system", locale)}`,
        meta: theme === "system" ? (es ? "Activo" : "Active") : undefined,
        icon: MonitorIcon,
        run: () => actions.setTheme("system"),
      },
      {
        id: "act:density",
        group: "actions",
        label: `${t("account.density", locale)}: ${density === "compact" ? t("density.comfortable", locale) : t("density.compact", locale)}`,
        icon: Rows3Icon,
        run: () => actions.setDensity(density === "compact" ? "comfortable" : "compact"),
      },
      {
        id: "act:lang",
        group: "actions",
        label: es ? "Language: English" : "Idioma: Español",
        icon: LanguagesIcon,
        run: () => setLocale(es ? "en" : "es"),
      },
      {
        id: "act:profile",
        group: "actions",
        label: user ? `${t("settings.profile", locale)} · ${displayName(user)}` : t("settings.profile", locale),
        meta: user ? (user.guest ? t("guest.label", locale) : `@${user.username}`) : undefined,
        icon: UserRoundIcon,
        run: () => actions.openSettings("profile"),
      },
      {
        id: "act:settings",
        group: "actions",
        label: t("settings.title", locale),
        icon: SettingsIcon,
        run: () => actions.openSettings(),
      },
      ...(user
        ? [
            {
              id: "act:signout",
              group: "actions" as const,
              label: t("account.signOut", locale),
              icon: LogOutIcon,
              run: () => {
                if (user.guest) actions.openSettings("account");
                else void actions.signOut();
              },
            },
          ]
        : []),
    ];
    const actionResults = actionCandidates.filter((a) => matches(`${a.label} ${a.meta ?? ""} profile perfil logout salir`));

    const groups: { key: SearchResult["group"]; title: string; items: SearchResult[] }[] = [];
    if (taskResults.length) groups.push({ key: "tasks", title: t("search.groupTasks", locale), items: taskResults });
    if (projectResults.length) groups.push({ key: "projects", title: t("search.groupProjects", locale), items: projectResults });
    if (viewResults.length) groups.push({ key: "views", title: t("search.groupViews", locale), items: viewResults });
    if (actionResults.length) groups.push({ key: "actions", title: t("search.groupActions", locale), items: actionResults });
    return groups;
  }, [query, projects, tasks, hasSharedProject, theme, density, locale, es, user]);

  return (
    <div className="task-view mx-auto flex w-full max-w-[960px] flex-col gap-5 px-4 pt-0 pb-6 md:gap-6 md:px-10 md:py-8">
      {/* Sticky iOS 26 top bar: back to Home since Search opens from Home's top-right magnifying glass */}
      <div className="ios-mobile-topbar flex items-center justify-between gap-2 md:hidden">
        <button
          type="button"
          onClick={() => actions.selectView("projects")}
          className="ios-glass-pill liquid-glass"
        >
          <ChevronLeftIcon aria-hidden="true" className="size-5 stroke-[2.15]" />
          <span>{t("nav.projects", locale)}</span>
        </button>
        <div className="flex items-center">
          {(status !== "live" || pendingOps > 0) && (
            <ConnectionBadge status={status} pendingOps={pendingOps} className="ml-0" />
          )}
        </div>
      </div>

      <header className="flex flex-col gap-3">
        <h1
          tabIndex={-1}
          data-list-heading
          className="text-[32px] leading-[1.12] font-bold tracking-[-0.03em] outline-none md:text-[28px] md:font-semibold md:tracking-[-0.025em]"
        >
          {t("nav.searchShort", locale)}
        </h1>

        <div className="ios-search-field md:rounded-lg md:border md:bg-muted/50">
          <SearchIcon aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            placeholder={t("search.placeholder", locale)}
            aria-label={t("nav.searchShort", locale)}
            autoComplete="off"
          />
          {query && (
            <button
              type="button"
              aria-label={t("task.clear", locale)}
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted-foreground/25 text-foreground"
            >
              <XIcon aria-hidden="true" className="size-3.5" />
            </button>
          )}
        </div>
      </header>

      {sections.length === 0 ? (
        <p className="py-12 text-center text-[15px] text-muted-foreground">{t("search.empty", locale)}</p>
      ) : (
        <div className="flex flex-col gap-5">
          {sections.map((section) => (
            <section key={section.key} aria-label={section.title} className="flex flex-col gap-2">
              <h2 className="px-2 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase md:px-0">
                {section.title}
              </h2>
              <div className="ios-grouped-card app-connected-list md:rounded-none md:bg-transparent">
                {section.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={item.run}
                      className={cn(
                        "ios-grouped-row flex min-h-[48px] w-full items-center gap-3 px-3.5 py-2.5 text-left active:bg-muted/60 md:rounded-lg md:px-2 md:hover:bg-muted/50",
                        item.dim && "text-muted-foreground",
                      )}
                    >
                      <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-muted/70 text-muted-foreground">
                        {item.glyph ?? <Icon aria-hidden="true" className="size-4" />}
                      </span>
                      <span className={cn("min-w-0 flex-1 truncate text-[16px] md:text-[14.5px]", item.group === "tasks" && item.dim && "line-through")}>
                        {item.label}
                      </span>
                      {item.meta && (
                        <span className="flex max-w-[38%] shrink-0 items-center gap-1 text-[13px] text-muted-foreground">
                          {item.metaGlyph}
                          <span className="truncate">{item.meta}</span>
                        </span>
                      )}
                      <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/45" />
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
