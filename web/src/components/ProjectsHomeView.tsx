import { useEffect, useRef, useState, useMemo } from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { createMenuController, Menu, MenuContent, MenuTrigger } from "@ui-sdk/react/menu";
import {
  ArchiveIcon,
  CalendarDaysIcon,
  CalendarIcon,
  ChevronRightIcon,
  InboxIcon,
  LayersIcon,
  LinkIcon,
  MoreHorizontalIcon,
  LogOutIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  UserCheckIcon,
  UsersIcon,
} from "lucide-react";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { ProjectMenuItems, runProjectAction } from "@/components/ProjectMenu";
import { CustomizeMobileHome, MobileHomeRecents, useHomeRecents } from "@/components/MobileHomeSections";
import { CreateProjectDialog } from "@/components/CreateProjectDialog";
import { CustomViewDialog } from "@/components/CustomViewDialog";
import { ConnectionBadge } from "@/components/Sidebar";
import { formatTodaySubtitle, isDueTodayOrOverdue, isUpcoming } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { useIsAndroidMobile } from "@/lib/media";
import { projectColorVar } from "@/lib/project-style";
import { actions, prefsOf, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { Project } from "../../../shared/types.ts";

/** Full-page iOS Reminders-style Home view: smart tiles, grouped projects, and archived projects. */
export function ProjectsHomeView() {
  const { projects, tasks, prefs, lastSeen, view, currentProjectId, user, status, pendingOps, customViews } = useStore();
  const locale = useLocale();
  const isAndroidMobile = useIsAndroidMobile();
  const [creatingView, setCreatingView] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [creatingProject, setCreatingProject] = useState(false);
  const homeRecents = useHomeRecents(user?.id);
  const [projectMenu] = useState(() => createMenuController<Project>());

  const { activeProjects, archivedProjects, hasSharedProject } = useMemo(() => {
    const active: Project[] = [];
    const archived: Project[] = [];
    let shared = false;
    for (const l of projects.values()) {
      if (l.members.length > 1) shared = true;
      if (prefsOf(l.id).archived) archived.push(l);
      else active.push(l);
    }
    return { activeProjects: active, archivedProjects: archived, hasSharedProject: shared };
  }, [projects, prefs]);

  const { openCounts, todayCount, upcomingCount, allOpenCount, assignedCount, unreadProjects } = useMemo(() => {
    const counts = new Map<number, number>();
    const unread = new Set<number>();
    let today = 0;
    let upcoming = 0;
    let allOpen = 0;
    let assigned = 0;
    for (const task of tasks.values()) {
      const project = projects.get(task.projectId);
      const isShared = (project?.members.length ?? 0) > 1;
      if (isShared && !(view === "project" && currentProjectId === task.projectId)) {
        const seenAt = lastSeen.get(task.projectId) ?? 0;
        const actor = task.done ? task.completedBy : task.createdBy;
        if (task.updatedAt > seenAt && actor !== user?.id) unread.add(task.projectId);
      }
      if (task.done) continue;
      allOpen++;
      counts.set(task.projectId, (counts.get(task.projectId) ?? 0) + 1);
      if (isDueTodayOrOverdue(task.dueDate)) today++;
      if (isUpcoming(task.dueDate, 7)) upcoming++;
      if (user && task.assignedTo === user.id) assigned++;
    }
    return { openCounts: counts, todayCount: today, upcomingCount: upcoming, allOpenCount: allOpen, assignedCount: assigned, unreadProjects: unread };
  }, [tasks, projects, lastSeen, view, currentProjectId, user]);

  return (
    <div className="task-view home-view mx-auto flex w-full max-w-[960px] flex-col gap-5 px-4 pt-0 pb-6 md:gap-6 md:px-10 md:py-8">
      {/* Sticky iOS 26 top bar: Search sits top-right while main "+" lives beside the bottom dock */}
      <div className="ios-mobile-topbar flex items-center justify-between gap-2 md:hidden">
        <div className="flex items-center gap-2">
          {user && <CustomizeMobileHome {...homeRecents} />}
          {(status !== "live" || pendingOps > 0) && (
            <ConnectionBadge status={status} pendingOps={pendingOps} className="ml-0" />
          )}
        </div>
        <div className="flex items-center gap-1">
          {isAndroidMobile && (
            <button
              type="button"
              onClick={() => actions.selectView("links")}
              aria-label={t("nav.links", locale)}
              title={t("nav.links", locale)}
              className="ios-glass-circle-btn liquid-glass"
            >
              <LinkIcon aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={() => actions.selectView("search")}
            aria-label={t("nav.searchShort", locale)}
            className="ios-glass-circle-btn liquid-glass"
          >
            <SearchIcon aria-hidden="true" />
          </button>
        </div>
      </div>

      <header className="flex items-center justify-between gap-2">
        <h1
          tabIndex={-1}
          data-list-heading
          className="text-[32px] leading-[1.12] font-bold tracking-[-0.03em] outline-none md:text-[28px] md:font-semibold md:tracking-[-0.025em]"
        >
          <span className="md:hidden">{t("nav.home", locale)}</span>
          <span className="hidden md:inline">{t("nav.projects", locale)}</span>
        </h1>
      </header>

      {/* Smart views 2-column grid */}
      <div className="app-home-shortcuts grid grid-cols-2 gap-3">
        <button
          type="button"
          className="ios-smart-tile"
          data-home-shortcut="today"
          onClick={() => actions.selectView("today")}
        >
          <div className="flex items-center justify-between">
            <span className="app-home-shortcut-icon inline-flex size-8 items-center justify-center rounded-full bg-[var(--app-tint)] text-[var(--app-tint-foreground)]">
              <CalendarIcon aria-hidden="true" className="size-4.5 stroke-[2.1]" />
            </span>
            <span className="app-home-count text-[24px] leading-none font-bold tracking-tight tabular-nums">{todayCount}</span>
          </div>
          <span className="app-home-label text-[14px] font-semibold text-muted-foreground">{t("nav.today", locale)}</span>
          <span className="android-only app-home-date">{formatTodaySubtitle(locale)}</span>
        </button>

        <button
          type="button"
          className="ios-smart-tile"
          data-home-shortcut="upcoming"
          onClick={() => actions.selectView("upcoming")}
        >
          <div className="flex items-center justify-between">
            <span className="app-home-shortcut-icon inline-flex size-8 items-center justify-center rounded-full bg-[var(--project-red)] text-white">
              <CalendarDaysIcon aria-hidden="true" className="size-4.5 stroke-[2.1]" />
            </span>
            <span className="app-home-count text-[24px] leading-none font-bold tracking-tight tabular-nums">{upcomingCount}</span>
          </div>
          <span className="app-home-label text-[14px] font-semibold text-muted-foreground">{t("nav.upcoming", locale)}</span>
        </button>

        {hasSharedProject ? (
          <>
            <button
              type="button"
              className="ios-smart-tile"
              data-home-shortcut="all"
              onClick={() => actions.selectView("all")}
            >
              <div className="flex items-center justify-between">
                <span className="app-home-shortcut-icon inline-flex size-8 items-center justify-center rounded-full bg-[var(--project-gray)] text-white">
                  <InboxIcon aria-hidden="true" className="size-4.5 stroke-[2.1]" />
                </span>
                <span className="app-home-count text-[24px] leading-none font-bold tracking-tight tabular-nums">{allOpenCount}</span>
              </div>
              <span className="app-home-label text-[14px] font-semibold text-muted-foreground">{t("nav.all", locale)}</span>
            </button>

            <button
              type="button"
              className="ios-smart-tile"
              data-home-shortcut="assigned"
              onClick={() => actions.selectView("assigned")}
            >
              <div className="flex items-center justify-between">
                <span className="app-home-shortcut-icon inline-flex size-8 items-center justify-center rounded-full bg-[var(--project-purple)] text-white">
                  <UserCheckIcon aria-hidden="true" className="size-4.5 stroke-[2.1]" />
                </span>
                <span className="app-home-count text-[24px] leading-none font-bold tracking-tight tabular-nums">{assignedCount}</span>
              </div>
              <span className="app-home-label text-[14px] font-semibold text-muted-foreground">{t(isAndroidMobile ? "nav.assignedShort" : "nav.assigned", locale)}</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            className="ios-smart-tile col-span-2"
            data-home-shortcut="all"
            onClick={() => actions.selectView("all")}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className="app-home-shortcut-icon inline-flex size-8 items-center justify-center rounded-full bg-[var(--project-gray)] text-white">
                  <InboxIcon aria-hidden="true" className="size-4.5 stroke-[2.1]" />
                </span>
                <span className="app-home-label text-[15px] font-semibold text-foreground">{t("nav.all", locale)}</span>
              </div>
              <span className="app-home-count text-[20px] leading-none font-bold tracking-tight tabular-nums">{allOpenCount}</span>
            </div>
          </button>
        )}
      </div>

      <MobileHomeRecents {...homeRecents} />

      {/* My views: pages joining several projects */}
      <section className="flex flex-col gap-2.5">
        <h2 className="px-2 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase md:px-0">
          {t("views.section", locale)}
        </h2>
        <div className="ios-grouped-card app-connected-list">
          {customViews.map((v) => {
            const names = v.projectIds.map((id) => projects.get(id)?.name).filter(Boolean).join(" · ");
            const count = v.projectIds.reduce((sum, id) => sum + (openCounts.get(id) ?? 0), 0);
            return (
              <button
                key={v.id}
                type="button"
                onClick={() => actions.selectCustomView(v.id)}
                className="ios-grouped-row flex min-h-[52px] w-full items-center gap-3 py-2.5 pr-3.5 pl-3.5 text-left active:bg-muted/50"
              >
                <span
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-full"
                  style={v.icon ? { background: "var(--color-muted)" } : { background: "var(--app-tint)", color: "#ffffff" }}
                >
                  {v.icon ? <span aria-hidden="true" className="text-[16px] leading-none">{v.icon}</span> : <LayersIcon aria-hidden="true" className="size-4 stroke-[2.2]" />}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[16px]">{v.name}</span>
                  {names && <span className="truncate text-xs text-muted-foreground">{names}</span>}
                </span>
                {count > 0 && <span className="text-[15px] text-muted-foreground tabular-nums">{count}</span>}
                <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/45" />
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setCreatingView(true)}
            className="ios-grouped-row flex min-h-[52px] w-full items-center gap-3 px-3.5 py-2.5 text-left text-[16px] font-semibold text-[var(--app-tint)] active:bg-muted/50"
          >
            <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--app-accent-soft)] text-[var(--app-tint)]">
              <PlusIcon aria-hidden="true" className="size-4.5 stroke-[2.35]" />
            </span>
            <span>{t("views.new", locale)}</span>
          </button>
        </div>
      </section>

      {/* My projects inset grouped card + dedicated New Project CTA */}
      <section className="app-home-projects flex flex-col gap-2.5">
        <h2 className="px-2 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase md:px-0">
          {t("projects.myProjects", locale)}
        </h2>
        {activeProjects.length > 0 && (
          <div className="app-home-project-rows ios-grouped-card app-connected-list">
            {activeProjects.map((l) => (
              <HomeProjectRow
                key={l.id}
                project={l}
                menu={projectMenu}
                count={openCounts.get(l.id) ?? 0}
                unread={unreadProjects.has(l.id)}
                isOwner={l.ownerId === user?.id}
                onSelect={() => actions.selectProject(l.id)}
              />
            ))}
          </div>
        )}

        <div className="app-home-create-project ios-grouped-card">
          <button
            type="button"
            aria-label={t("nav.newProject", locale)}
            title={t("nav.newProject", locale)}
            onClick={() => setCreatingProject(true)}
            className="flex min-h-[52px] w-full items-center gap-3 px-3.5 py-2.5 text-left text-[16px] font-semibold text-[var(--app-tint)] active:bg-muted/50"
          >
            <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--app-accent-soft)] text-[var(--app-tint)]">
              <PlusIcon aria-hidden="true" className="size-4.5 stroke-[2.35]" />
            </span>
            <span className="app-home-create-label">{t("nav.newProject", locale)}</span>
          </button>
        </div>
      </section>

      {/* Archived projects */}
      {archivedProjects.length > 0 && (
        <Collapsible open={archivedOpen} onOpenChange={setArchivedOpen} className="flex flex-col gap-2">
          <CollapsibleTrigger className="flex items-center gap-1.5 px-2 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase md:px-0">
            <ArchiveIcon aria-hidden="true" className="size-3.5" />
            <span>
              {t("nav.archived", locale)} ({archivedProjects.length})
            </span>
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <div className="ios-grouped-card app-connected-list">
              {archivedProjects.map((l) => (
                <HomeProjectRow
                  key={l.id}
                  project={l}
                  menu={projectMenu}
                  count={openCounts.get(l.id) ?? 0}
                  unread={false}
                  isOwner={l.ownerId === user?.id}
                  onSelect={() => actions.selectProject(l.id)}
                />
              ))}
            </div>
          </CollapsiblePanel>
        </Collapsible>
      )}

      <Menu
        controller={projectMenu}
        presentation="auto"
        onAction={(value) => void runProjectAction(projects.get(projectMenu.getPayload()?.id ?? -1), value)}
      >
        <MenuContent<Project> collisionPadding={8}>
          {(s) => {
            const live = s.payload && projects.get(s.payload.id);
            return live && <ProjectMenuItems project={live} />;
          }}
        </MenuContent>
      </Menu>
      <CreateProjectDialog open={creatingProject} onOpenChange={setCreatingProject} />
      <CustomViewDialog open={creatingView} onOpenChange={setCreatingView} />
    </div>
  );
}

const SWIPE_WIDTH = 92;

function HomeProjectRow({
  project,
  menu,
  count,
  unread,
  isOwner,
  onSelect,
}: {
  project: Project;
  menu: ReturnType<typeof createMenuController<Project>>;
  count: number;
  unread: boolean;
  isOwner: boolean;
  onSelect: () => void;
}) {
  const locale = useLocale();
  const color = project.color ? projectColorVar(project.color) : "var(--app-tint)";

  // Swipe left to reveal Delete (owner) or Leave — same feel as task rows.
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [swiping, setSwiping] = useState(false);
  const swipe = useRef<{ x: number; y: number; base: number; horizontal: boolean } | null>(null);
  const suppressTap = useRef(false);

  useEffect(() => {
    const close = (event: Event) => {
      if ((event as CustomEvent<number>).detail === project.id) return;
      setOpen(false);
      setSwiping(false);
      swipe.current = null;
    };
    window.addEventListener("a1:project-swipe", close);
    return () => window.removeEventListener("a1:project-swipe", close);
  }, [project.id]);

  function closeSwipe() {
    setOpen(false);
    setSwiping(false);
    setOffset(0);
    swipe.current = null;
  }

  const translate = swiping ? offset : open ? -SWIPE_WIDTH : 0;

  return (
    <div
      className="ios-grouped-row project-row-swipe-track"
      style={{ touchAction: "pan-y pinch-zoom" }}
      onTouchStart={(e) => {
        suppressTap.current = false;
        swipe.current = null;
        // Mobile layout only: the row layers are styled under the < 768px iOS presentation.
        if (e.touches.length !== 1 || !matchMedia("(max-width: 767px)").matches) return;
        if ((e.target as HTMLElement).closest(".task-row-swipe-btn")) return;
        const touch = e.touches[0]!;
        if (touch.clientX < 24 || touch.clientX > window.innerWidth - 24) return;
        window.dispatchEvent(new CustomEvent("a1:project-swipe", { detail: project.id }));
        swipe.current = { x: touch.clientX, y: touch.clientY, base: open ? -SWIPE_WIDTH : 0, horizontal: false };
      }}
      onTouchMove={(e) => {
        const start = swipe.current;
        if (!start) return;
        if (e.touches.length !== 1) {
          closeSwipe();
          return;
        }
        const dx = e.touches[0]!.clientX - start.x;
        const dy = e.touches[0]!.clientY - start.y;
        if (!start.horizontal && Math.abs(dy) > 12 && Math.abs(dy) >= Math.abs(dx)) {
          swipe.current = null;
          return;
        }
        if (!start.horizontal && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.5) {
          start.horizontal = true;
          setSwiping(true);
        }
        if (start.horizontal) {
          suppressTap.current = true;
          setOffset(Math.max(-(SWIPE_WIDTH + 14), Math.min(0, start.base + dx)));
        }
      }}
      onTouchEnd={() => {
        const active = swipe.current;
        swipe.current = null;
        setSwiping(false);
        if (!active?.horizontal) return;
        setOpen(offset <= -44);
        setOffset(0);
      }}
      onTouchCancel={closeSwipe}
      onClickCapture={(e) => {
        if (suppressTap.current) {
          e.preventDefault();
          e.stopPropagation();
          suppressTap.current = false;
        } else if (open && !(e.target as HTMLElement).closest(".task-row-swipe-btn")) {
          e.preventDefault();
          e.stopPropagation();
          closeSwipe();
        }
      }}
    >
      {(swiping || open) && (
        <div className="task-row-swipe-bg" aria-hidden={!open}>
          <button
            type="button"
            tabIndex={open ? 0 : -1}
            className="task-row-swipe-btn project-row-swipe-delete ml-auto"
            style={{ opacity: translate < -8 ? 1 : 0 }}
            onClick={() => {
              closeSwipe();
              void runProjectAction(project, isOwner ? "delete" : "leave");
            }}
          >
            {isOwner ? <Trash2Icon aria-hidden="true" /> : <LogOutIcon aria-hidden="true" />}
            <span>{isOwner ? t("task.delete", locale) : t("project.leaveShort", locale)}</span>
          </button>
        </div>
      )}

      <div
        data-swiping={swiping || undefined}
        style={{ transform: translate ? `translate3d(${translate}px, 0, 0)` : undefined }}
        className="task-row-foreground project-row-foreground flex items-center"
      >
        <button
          type="button"
          onClick={onSelect}
          className="flex min-h-[52px] min-w-0 flex-1 items-center gap-3 py-2.5 pr-1 pl-3.5 text-left active:bg-muted/50"
        >
          <span
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-full"
            style={project.icon ? { background: "var(--color-muted)" } : { background: color, color: "#ffffff" }}
          >
            {project.icon ? (
              <span aria-hidden="true" className="text-[16px] leading-none">
                {project.icon}
              </span>
            ) : (
              <ProjectGlyph project={{ ...project, color: null }} size="md" className="text-white" />
            )}
          </span>

          <span className={cn("min-w-0 flex-1 truncate text-[16px]")}>
            {project.name}
            {project.members.length > 1 && <span className="sr-only">{t("sidebar.sharedSuffix", locale)}</span>}
          </span>

          {project.members.length > 1 && <UsersIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground/70" />}
          {unread && <span aria-label="New activity" className="size-2 shrink-0 rounded-full bg-[var(--app-tint)]" />}
          {count > 0 && <span className="text-[15px] text-muted-foreground tabular-nums">{count}</span>}
          <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/45" />
        </button>

        <MenuTrigger
          controller={menu}
          payload={project}
          aria-label={`Options for ${project.name}`}
          className="ios-row-menu-btn mr-1.5 inline-flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground/70 active:bg-muted"
        >
          <MoreHorizontalIcon className="size-4" />
        </MenuTrigger>
      </div>
    </div>
  );
}
