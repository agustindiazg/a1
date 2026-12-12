import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import {
  createMenuController,
  Menu,
  MenuContent,
  MenuContextTrigger,
  MenuTrigger,
} from "@ui-sdk/react/menu";
import {
  ArchiveIcon,
  CalendarDaysIcon,
  CalendarIcon,
  NotebookTextIcon,
  LinkIcon,
  GripVerticalIcon,
  InboxIcon,
  LayersIcon,
  LogOutIcon,
  MoreHorizontalIcon,
  PanelLeftCloseIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  UserCheckIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { ProjectMenuItems, runProjectAction } from "@/components/ProjectMenu";
import { UserAvatar } from "@/components/ui/user-avatar";
import { CreateProjectDialog } from "@/components/CreateProjectDialog";
import { CustomViewDialog } from "@/components/CustomViewDialog";
import { isDueTodayOrOverdue, isUpcoming } from "@/lib/dates";
import { APP_ICON_URL } from "@/lib/env";
import { t, tf, useLocale } from "@/lib/i18n";
import { toggleSidebarKeepingFocus } from "@/lib/sidebar";
import { actions, displayName, prefsOf, useStore, type ConnectionStatus } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { CustomView, Project } from "../../../shared/types.ts";

export function ConnectionBadge({
  status,
  pendingOps = 0,
  className,
}: {
  status: ConnectionStatus;
  pendingOps?: number;
  className?: string;
}) {
  const locale = useLocale();
  const baseLabel =
    status === "live"
      ? t("status.live", locale)
      : status === "offline"
        ? t("status.offline", locale)
        : t("status.connecting", locale);
  const label =
    status === "offline" && pendingOps > 0
      ? `${baseLabel} · ${pendingOps}`
      : status !== "offline" && pendingOps > 0
        ? `Syncing ${pendingOps}…`
        : baseLabel;
  return (
    <span className={cn("ml-auto inline-flex items-center gap-1.5 text-xs text-muted-foreground", className)} role="status">
      <span
        aria-hidden="true"
        className={cn(
          "size-2 rounded-full",
          status === "live" && pendingOps === 0
            ? "bg-success"
            : status === "offline"
              ? "bg-destructive"
              : "animate-pulse bg-warning",
        )}
      />
      {label}
    </span>
  );
}

/** Projects navigation. Rendered in the desktop sidebar and inside the mobile drawer. */
export function Sidebar({ onNavigate, collapsible = false }: { onNavigate?: () => void; collapsible?: boolean }) {
  const { projects, tasks, prefs, lastSeen, view, currentProjectId, user, status, pendingOps, customViews, currentCustomViewId } = useStore();
  const [creatingView, setCreatingView] = useState(false);
  const locale = useLocale();
  const [creating, setCreating] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  // One menu for every row; each row's triggers pass the row's project as the payload.
  const [projectMenu] = useState(() => createMenuController<Project>());
  const navProjectRef = useRef<HTMLDivElement>(null);
  const [draggingProjectId, setDraggingProjectId] = useState<number | null>(null);
  const [dropProject, setDropProject] = useState<{ id: number; edge: "before" | "after" } | null>(null);
  const dropProjectRef = useRef(dropProject);
  dropProjectRef.current = dropProject;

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
    for (const t of tasks.values()) {
      const project = projects.get(t.projectId);
      const isShared = (project?.members.length ?? 0) > 1;
      if (isShared && !(view === "project" && currentProjectId === t.projectId)) {
        const seenAt = lastSeen.get(t.projectId) ?? 0;
        const actor = t.done ? t.completedBy : t.createdBy;
        if (t.updatedAt > seenAt && actor !== user?.id) unread.add(t.projectId);
      }
      if (t.done) continue;
      allOpen++;
      counts.set(t.projectId, (counts.get(t.projectId) ?? 0) + 1);
      if (isDueTodayOrOverdue(t.dueDate)) today++;
      if (isUpcoming(t.dueDate, 7)) upcoming++;
      if (user && t.assignedTo === user.id) assigned++;
    }
    return { openCounts: counts, todayCount: today, upcomingCount: upcoming, allOpenCount: allOpen, assignedCount: assigned, unreadProjects: unread };
  }, [tasks, projects, lastSeen, view, currentProjectId, user]);

  function startProjectDrag(project: Project, event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || activeProjects.length < 2) return;
    event.preventDefault();
    setDraggingProjectId(project.id);
    setDropProject(null);

    const onMove = (e: PointerEvent) => {
      const container = navProjectRef.current;
      if (!container) return;
      const rows = [...container.querySelectorAll<HTMLElement>("[data-sidebar-project-id]")];
      let hit: { id: number; edge: "before" | "after" } | null = null;
      for (const el of rows) {
        const rect = el.getBoundingClientRect();
        if (e.clientY >= rect.top && e.clientY <= rect.bottom) {
          const id = Number(el.dataset["sidebarProjectId"]);
          if (id !== project.id) {
            hit = { id, edge: e.clientY < rect.top + rect.height / 2 ? "before" : "after" };
          }
          break;
        }
      }
      setDropProject(hit);
    };

    const onEnd = (event: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      const drop = dropProjectRef.current;
      setDraggingProjectId(null);
      setDropProject(null);
      if (event.type === "pointercancel" || !drop) return;
      const ids = activeProjects.map((l) => l.id).filter((id) => id !== project.id);
      const idx = ids.indexOf(drop.id);
      if (idx < 0) return;
      ids.splice(drop.edge === "before" ? idx : idx + 1, 0, project.id);
      void actions.reorderProjects([...ids, ...archivedProjects.map((l) => l.id)]);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  }

  function moveProjectByKey(project: Project, direction: -1 | 1) {
    const ids = activeProjects.map((l) => l.id);
    const idx = ids.indexOf(project.id);
    const nextIdx = idx + direction;
    if (idx < 0 || nextIdx < 0 || nextIdx >= ids.length) return;
    ids.splice(idx, 1);
    ids.splice(nextIdx, 0, project.id);
    void actions.reorderProjects([...ids, ...archivedProjects.map((l) => l.id)]);
  }

  return (
    <div className="flex h-full flex-col gap-3 p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
      <div className="flex items-center gap-2 px-2 pt-1">
        <img src={APP_ICON_URL} alt="" className="size-6" />
        <span className="font-semibold">A1 Todo</span>
        <ConnectionBadge status={status} pendingOps={pendingOps} />
        {collapsible && (
          <Button
            variant="ghost"
            size="icon-sm"
            data-sidebar-toggle="collapse"
            aria-label="Hide sidebar"
            title="Hide sidebar (⌘B)"
            onClick={toggleSidebarKeepingFocus}
            className="size-7 text-muted-foreground"
          >
            <PanelLeftCloseIcon />
          </Button>
        )}
      </div>

      <button
        type="button"
        onClick={() => {
          actions.setCommandOpen(true);
          onNavigate?.();
        }}
        className="flex h-8 items-center gap-2 rounded-md border bg-background/70 px-2.5 text-xs text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none"
      >
        <SearchIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="flex-1 text-left">{t("nav.search", locale)}</span>
        <kbd className="hidden rounded border bg-muted px-1 py-0.5 font-mono text-[0.625rem] sm:inline">⌘K</kbd>
      </button>

      <nav aria-label="Projects" className="flex flex-1 flex-col gap-0.5 overflow-y-auto">
        <div className="mb-2 flex flex-col gap-0.5">
          <SmartViewRow
            icon={CalendarIcon}
            label={t("nav.today", locale)}
            active={view === "today"}
            count={todayCount}
            onSelect={() => {
              actions.selectView("today");
              onNavigate?.();
            }}
          />
          <SmartViewRow
            icon={CalendarDaysIcon}
            label={t("nav.upcoming", locale)}
            active={view === "upcoming"}
            count={upcomingCount}
            onSelect={() => {
              actions.selectView("upcoming");
              onNavigate?.();
            }}
          />
          <SmartViewRow
            icon={InboxIcon}
            label={t("nav.all", locale)}
            active={view === "all"}
            count={allOpenCount}
            onSelect={() => {
              actions.selectView("all");
              onNavigate?.();
            }}
          />
          <SmartViewRow
            icon={NotebookTextIcon}
            label={t("nav.notes", locale)}
            active={view === "notes" || view === "note"}
            count={0}
            onSelect={() => {
              actions.selectView("notes");
              onNavigate?.();
            }}
          />
          <SmartViewRow
            icon={LinkIcon}
            label={t("nav.links", locale)}
            active={view === "links"}
            count={0}
            onSelect={() => {
              actions.selectView("links");
              onNavigate?.();
            }}
          />
          {hasSharedProject && (
            <SmartViewRow
              icon={UserCheckIcon}
              label={t("nav.assigned", locale)}
              active={view === "assigned"}
              count={assignedCount}
              onSelect={() => {
                actions.selectView("assigned");
                onNavigate?.();
              }}
            />
          )}
        </div>

        <div className="flex items-center justify-between px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground/80 uppercase">
          {t("views.section", locale)}
          <Button variant="ghost" size="icon-sm" className="size-6" aria-label={t("views.new", locale)} onClick={() => setCreatingView(true)}>
            <PlusIcon />
          </Button>
        </div>
        <div className="mb-3 flex flex-col gap-0.5">
          {customViews.map((v) => (
            <CustomViewRow
              key={v.id}
              view={v}
              active={view === "custom-view" && currentCustomViewId === v.id}
              count={v.projectIds.reduce((sum, id) => sum + (openCounts.get(id) ?? 0), 0)}
              onSelect={() => {
                actions.selectCustomView(v.id);
                onNavigate?.();
              }}
            />
          ))}
          {customViews.length === 0 && (
            <button
              type="button"
              onClick={() => setCreatingView(true)}
              className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[13.5px] text-muted-foreground transition-colors hover:bg-muted/80 hover:text-foreground"
            >
              <LayersIcon className="size-4 shrink-0" aria-hidden="true" />
              <span className="flex-1 truncate">{t("views.new", locale)}</span>
            </button>
          )}
        </div>

        <div className="flex items-center justify-between px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground/80 uppercase">
          {t("nav.projects", locale)}
          <Button variant="ghost" size="icon-sm" className="size-6" aria-label={t("nav.newProject", locale)} onClick={() => setCreating(true)}>
            <PlusIcon />
          </Button>
        </div>

        <div ref={navProjectRef} className="flex flex-col gap-0.5">
          {activeProjects.map((l) => (
            <ProjectRow
              key={l.id}
              project={l}
              menu={projectMenu}
              active={view === "project" && l.id === currentProjectId}
              count={openCounts.get(l.id) ?? 0}
              unread={unreadProjects.has(l.id)}
              canReorder={activeProjects.length > 1}
              reserveDragSpace={activeProjects.length > 1}
              dragState={
                draggingProjectId === l.id
                  ? "dragging"
                  : dropProject?.id === l.id
                    ? dropProject.edge === "before"
                      ? "drop-before"
                      : "drop-after"
                    : null
              }
              onDragHandlePointerDown={(e) => startProjectDrag(l, e)}
              onMoveByKey={(dir) => moveProjectByKey(l, dir)}
              onSelect={() => {
                actions.selectProject(l.id);
                onNavigate?.();
              }}
            />
          ))}
        </div>

        {archivedProjects.length > 0 && (
          <Collapsible open={archivedOpen} onOpenChange={setArchivedOpen} className="mt-3">
            <CollapsibleTrigger className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground">
              <ArchiveIcon aria-hidden="true" className="size-3.5" />
              <span>
                {t("nav.archived", locale)} ({archivedProjects.length})
              </span>
            </CollapsibleTrigger>
            <CollapsiblePanel className="mt-0.5 flex flex-col gap-0.5">
              {archivedProjects.map((l) => (
                <ProjectRow
                  key={l.id}
                  project={l}
                  menu={projectMenu}
                  active={view === "project" && l.id === currentProjectId}
                  count={openCounts.get(l.id) ?? 0}
                  unread={false}
                  canReorder={false}
                  reserveDragSpace={activeProjects.length > 1}
                  dragState={null}
                  onSelect={() => {
                    actions.selectProject(l.id);
                    onNavigate?.();
                  }}
                />
              ))}
            </CollapsiblePanel>
          </Collapsible>
        )}

        {/* The payload is a snapshot from when the menu opened; read the live project by id instead. */}
        <Menu
          controller={projectMenu}
          onAction={(value) => void runProjectAction(projects.get(projectMenu.getPayload()?.id ?? -1), value)}
        >
          <MenuContent<Project> collisionPadding={8}>
            {(s) => {
              const live = s.payload && projects.get(s.payload.id);
              return live && <ProjectMenuItems project={live} />;
            }}
          </MenuContent>
        </Menu>
      </nav>

      {user && (
        <AccountFooter onNavigate={onNavigate} />
      )}

      <CustomViewDialog open={creatingView} onOpenChange={setCreatingView} />

      <CreateProjectDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={() => onNavigate?.()}
      />
    </div>
  );
}

/** A custom view in the sidebar: its emoji (or a stack icon), name and open tasks across its projects. */
function CustomViewRow({ view, active, count, onSelect }: { view: CustomView; active: boolean; count: number; onSelect: () => void }) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={onSelect}
      className={cn(
        "flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[13.5px] transition-colors outline-none hover:bg-muted/80 focus-visible:ring-[3px] focus-visible:ring-ring",
        active ? "sidebar-nav-active hover:bg-[var(--app-accent-soft)]" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {view.icon ? (
        <span className="inline-flex size-4 shrink-0 items-center justify-center text-[14px] leading-none" aria-hidden="true">
          {view.icon}
        </span>
      ) : (
        <LayersIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      )}
      <span className="flex-1 truncate">{view.name}</span>
      {count > 0 && <span className="pr-1 text-xs text-muted-foreground tabular-nums">{count}</span>}
    </button>
  );
}

function SmartViewRow({
  icon: Icon,
  label,
  active,
  count,
  onSelect,
}: {
  icon: LucideIcon;
  label: string;
  active: boolean;
  count: number;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={onSelect}
      className={cn(
        "flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[13.5px] transition-colors outline-none hover:bg-muted/80 focus-visible:ring-[3px] focus-visible:ring-ring",
        active ? "sidebar-nav-active hover:bg-[var(--app-accent-soft)]" : "text-muted-foreground hover:text-foreground",
      )}
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="flex-1 truncate">{label}</span>
      {count > 0 && <span className="pr-1 text-xs text-muted-foreground tabular-nums">{count}</span>}
    </button>
  );
}

type ProjectRowProps = {
  project: Project;
  menu: ReturnType<typeof createMenuController<Project>>;
  active: boolean;
  count: number;
  unread: boolean;
  canReorder: boolean;
  reserveDragSpace: boolean;
  dragState: "dragging" | "drop-before" | "drop-after" | null;
  onDragHandlePointerDown?: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onMoveByKey?: (direction: -1 | 1) => void;
  onSelect: () => void;
};

/** A sidebar row: navigates on click, opens the project menu on right-click, long press, Shift+F10 or its ⋯. */
function ProjectRow({
  project,
  menu,
  active,
  count,
  unread,
  canReorder,
  reserveDragSpace,
  dragState,
  onDragHandlePointerDown,
  onMoveByKey,
  onSelect,
}: ProjectRowProps) {
  const locale = useLocale();
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!canReorder || !onMoveByKey || !event.altKey) return;
    if (event.key === "ArrowUp") {
      event.preventDefault();
      onMoveByKey(-1);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      onMoveByKey(1);
    }
  }

  return (
    <MenuContextTrigger
      controller={menu}
      payload={project}
      data-sidebar-project-id={project.id}
      className={cn(
        "group relative flex items-center rounded-md transition-colors hover:bg-muted data-open:bg-muted data-open:ring-1 data-open:ring-border",
        dragState === "dragging" && "bg-muted opacity-60",
        dragState === "drop-before" && "shadow-[inset_0_2px_0_0_var(--color-primary)]",
        dragState === "drop-after" && "shadow-[inset_0_-2px_0_0_var(--color-primary)]",
      )}
    >
      {canReorder && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Reorder ${project.name}`}
          title="Drag to reorder (or Alt+↑/↓)"
          onPointerDown={onDragHandlePointerDown}
          className="absolute left-0.5 z-10 hidden size-5 touch-none cursor-grab items-center justify-center rounded text-muted-foreground/60 opacity-0 transition-opacity hover:text-foreground active:cursor-grabbing pointer-fine:flex pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100"
        >
          <GripVerticalIcon className="size-3.5" />
        </button>
      )}
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={onSelect}
        onKeyDown={onKeyDown}
        className={cn(
          "flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 pr-9 text-left text-[13.5px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring",
          reserveDragSpace && "pointer-fine:pl-6",
          active ? "sidebar-nav-active" : "text-foreground/90",
        )}
      >
        <ProjectGlyph project={project} />
        <span className="min-w-0 flex-1 truncate">
          {project.name}
          {project.members.length > 1 && <span className="sr-only">{t("sidebar.sharedSuffix", locale)}</span>}
        </span>
        {/* With an emoji in the generic icon's place, still show that the project is shared. */}
        {project.icon && project.members.length > 1 && (
          <UsersIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
        )}
        {unread && <span aria-label="New activity" className="size-1.5 shrink-0 rounded-full bg-primary" />}
        {count > 0 && (
          <span
            className={cn(
              "text-xs text-muted-foreground tabular-nums",
              // On desktop, the ⋯ takes the count's place on hover/focus; on touch, keep count clear of ⋯.
              "pointer-fine:absolute pointer-fine:right-3 pointer-fine:group-focus-within:invisible pointer-fine:group-hover:invisible pointer-fine:group-data-open:invisible",
            )}
          >
            {count}
          </span>
        )}
      </button>
      <MenuTrigger
        controller={menu}
        payload={project}
        aria-label={`Options for ${project.name}`}
        className={buttonVariants({
          variant: "ghost",
          size: "icon-sm",
          className:
            "absolute right-1 size-7 opacity-70 hover:bg-background data-open:opacity-100 pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100",
        })}
      >
        <MoreHorizontalIcon />
      </MenuTrigger>
    </MenuContextTrigger>
  );
}

function AccountFooter({ onNavigate }: { onNavigate?: () => void }) {
  const { user, view } = useStore();
  const locale = useLocale();
  const [guestSignOutOpen, setGuestSignOutOpen] = useState(false);

  if (!user) return null;

  function openSettings(section: "account" | null = null) {
    actions.openSettings(section);
    onNavigate?.();
  }

  return (
    <div className="flex flex-col gap-1.5 pb-[env(safe-area-inset-bottom)]">
      {user.superAdmin && <SmartViewRow icon={SettingsIcon} label={locale === "es" ? "Administración" : "Administration"}
        active={view === "admin"} count={0} onSelect={() => { actions.selectView("admin"); onNavigate?.(); }} />}
      <SmartViewRow
        icon={SettingsIcon}
        label={t("account.settings", locale)}
        active={view === "settings"}
        count={0}
        onSelect={() => openSettings()}
      />

      <div className="flex items-center gap-2 rounded-md border p-2">
        <UserAvatar user={user} size="md" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium">{displayName(user)}</span>
          {user.guest ? (
            <span className="truncate text-xs text-muted-foreground">
              {t("guest.label", locale)} ·{" "}
              <button
                type="button"
                aria-label={t("guest.saveItLabel", locale)}
                onClick={() => openSettings("account")}
                className="rounded-sm font-medium text-foreground underline underline-offset-2 outline-none hover:no-underline focus-visible:ring-[3px] focus-visible:ring-ring"
              >
                {t("guest.saveIt", locale)}
              </button>
            </span>
          ) : (
            user.displayName && <span className="truncate text-xs text-muted-foreground">@{user.username}</span>
          )}
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("account.signOut", locale)}
          title={t("account.signOut", locale)}
          onClick={() => (user.guest ? setGuestSignOutOpen(true) : void actions.signOut())}
          className="size-7 shrink-0 text-muted-foreground hover:text-destructive"
        >
          <LogOutIcon />
        </Button>
      </div>

      <AlertDialog
        open={guestSignOutOpen}
        onOpenChange={(open, details) => {
          setGuestSignOutOpen(open);
          if (open) return;
          if (details.returnValue === "save") openSettings("account");
          else if (details.returnValue === "signout") void actions.signOut();
        }}
      >
        <AlertDialogBackdrop />
        <AlertDialogContent>
          <div className="flex flex-col gap-2">
            <AlertDialogTitle className="text-lg font-semibold">{t("guest.signOutTitle", locale)}</AlertDialogTitle>
            <AlertDialogDescription className="text-muted-foreground">
              {tf("guest.signOutBody", { name: `@${user.username}` }, locale)}
            </AlertDialogDescription>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AlertDialogClose className={buttonVariants({ variant: "ghost" })}>{t("common.cancel", locale)}</AlertDialogClose>
            <AlertDialogClose value="signout" className={buttonVariants({ variant: "destructive" })}>
              {t("guest.signOutAnyway", locale)}
            </AlertDialogClose>
            <AlertDialogClose value="save" className={buttonVariants({ variant: "default" })}>
              {t("guest.saveAccount", locale)}
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
