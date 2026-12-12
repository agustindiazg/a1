import { CalendarIcon, HomeIcon, LinkIcon, NotebookTextIcon, PlusIcon, SettingsIcon, SquarePenIcon, UserRoundIcon } from "lucide-react";
import { t, useLocale } from "@/lib/i18n";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm";
import { Toaster } from "@/components/ui/toaster";
import { AuthScreen } from "@/components/AuthScreen";
import { CommandPalette } from "@/components/CommandPalette";
import { JoinScreen } from "@/components/JoinScreen";
import { ProjectsHomeView } from "@/components/ProjectsHomeView";
import { MobileCapture } from "@/components/MobileCapture";
import { ProjectView } from "@/components/ProjectView";
import { NameDialog } from "@/components/NameDialog";
import { ProfileView } from "@/components/ProfileView";
import { LinkComposerDialog, LinksHomeView } from "@/components/LinksView";
import { NotesHomeView } from "@/components/NotesHomeView";
// The note editor (CodeMirror) loads on first use.
const NoteView = lazy(() => import("@/components/NoteView").then((m) => ({ default: m.NoteView })));
// Loaded on first visit (and warmed up when idle so mobile push transitions never flash a fallback).
const loadSettingsView = () => import("@/components/SettingsView").then((m) => ({ default: m.SettingsView }));
const AdminView = lazy(() => import("./components/AdminView"));
const SettingsView = lazy(loadSettingsView);
const ProjectSettingsDialog = lazy(() => import("@/components/ProjectSettingsDialog").then((m) => ({ default: m.ProjectSettingsDialog })));
const OAuthConsentScreen = lazy(() => import("@/components/OAuthConsentScreen").then((m) => ({ default: m.OAuthConsentScreen })));
import { ShareDialog } from "@/components/ShareDialog";
import { ShortcutsDialog } from "@/components/ShortcutsDialog";
import { GuestOnboarding } from "@/components/GuestOnboarding";
import { Sidebar } from "@/components/Sidebar";
import { SearchView } from "@/components/SearchView";
import { SmartView } from "@/components/SmartView";
import { TaskDetailPane } from "@/components/TaskDetailPane";
import { UpdateBanner } from "@/components/UpdateBanner";
import { useShortcut } from "@ui-sdk/react/shortcuts";
import { useIsAndroidMobile, useIsMobile } from "@/lib/media";
import { SIDEBAR_SHORTCUT, toggleSidebarKeepingFocus, useSidebarCollapsed } from "@/lib/sidebar";
import { cn } from "@/lib/utils";
import { TransferOwnerDialog } from "@/components/TransferOwnerDialog";
import { actions, getState, prefsOf, useStore, type ProjectDialog } from "@/lib/store";
import type { Project } from "../../shared/types.ts";

const mobileTabs = [
  { view: "projects", label: "nav.home", Icon: HomeIcon },
  { view: "today", label: "nav.today", Icon: CalendarIcon },
  { view: "notes", label: "nav.notes", Icon: NotebookTextIcon },
  { view: "links", label: "nav.links", Icon: LinkIcon },
  { view: "profile", label: "nav.profile", Icon: UserRoundIcon },
] as const;

function isEditableElement(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export function App() {
  const { phase, projects, view, currentProjectId, currentNoteId, currentCustomViewId, customViews, joinToken, user, onboardingOpen } = useStore();
  const locale = useLocale();
  const isMobile = useIsMobile();
  const isAndroidMobile = useIsAndroidMobile();
  const sidebarCollapsed = useSidebarCollapsed();
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    void actions.boot();
  }, []);

  // Preload Settings chunk once idle so navigating into Settings animates instantly (no Suspense flash).
  useEffect(() => {
    if (phase !== "ready") return;
    const timer = setTimeout(() => {
      void loadSettingsView();
    }, 1200);
    return () => clearTimeout(timer);
  }, [phase]);

  useEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, [view, currentProjectId, currentNoteId, currentCustomViewId]);

  useShortcut(
    "mod+k",
    () => {
      if (getState().phase !== "ready" || getState().view === "admin") return;
      if (matchMedia("(max-width: 767px)").matches) {
        actions.selectView("search");
      } else {
        actions.setCommandOpen(!getState().commandOpen);
      }
    },
    { description: "Open command palette" },
  );

  // Global lightweight keyboard shortcuts when not typing in an input or inside an open dialog.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const s = getState();
      if (s.phase !== "ready" || s.view === "admin" || s.dialog || s.commandOpen || s.shortcutsOpen) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableElement(document.activeElement)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;

      if (event.key === "?") {
        event.preventDefault();
        actions.setShortcutsOpen(true);
        return;
      }
      if (event.key === "[" || event.key === "]") {
        const activeProjects = [...s.projects.values()].filter((l) => !prefsOf(l.id).archived);
        if (activeProjects.length < 2) return;
        event.preventDefault();
        const idx = activeProjects.findIndex((l) => l.id === s.currentProjectId);
        const step = event.key === "[" ? -1 : 1;
        const next = activeProjects[(idx + step + activeProjects.length) % activeProjects.length]!;
        actions.selectProject(next.id);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const project = currentProjectId === null ? undefined : projects.get(currentProjectId);
  const customView = view === "custom-view" ? customViews.find((v) => v.id === currentCustomViewId) : undefined;
  const inProjectsStack =
    view === "projects" || view === "project" || view === "custom-view" || view === "upcoming" || view === "all" || view === "assigned" || view === "search" || (isAndroidMobile && view === "links");
  const inProfileStack = view === "admin" || view === "profile" || view === "settings";
  const hasActiveProject = [...projects.values()].some((l) => !prefsOf(l.id).archived);
  const showMobileDock = view !== "note";
  const mobileActionKind = inProfileStack ? "settings" : isAndroidMobile ? "create" : view === "notes" ? "note" : view === "links" ? "link" : "task";

  return (
    <>
      {phase === "loading" ? (
        <LoadingView />
      ) : phase === "signed-out" ? (
        <AuthScreen />
      ) : onboardingOpen ? (
        <GuestOnboarding />
      ) : view === "admin" && user?.superAdmin ? (
        <Suspense fallback={<LoadingView />}><AdminView /></Suspense>
      ) : view === "oauth-authorize" ? (
        <Suspense fallback={<LoadingView />}>
          <OAuthConsentScreen />
        </Suspense>
      ) : (
        <div className="app-shell relative flex h-full flex-col overflow-hidden md:flex-row">
          {/* Desktop: fixed sidebar */}
          <DesktopSidebar />

          <div
            className={cn(
              "app-workspace relative flex min-h-0 min-w-0 flex-1 overflow-hidden md:gap-2.5 md:p-2.5",
              !sidebarCollapsed && "md:pl-0",
            )}
          >
            {/* Desktop card chrome lives on this frame so page transitions only animate <main>'s contents. */}
            <div className="app-main-frame flex min-h-0 min-w-0 flex-1 flex-col md:overflow-hidden md:rounded-2xl md:border md:border-[var(--app-pane-border)] md:bg-[var(--app-surface)] md:shadow-[0_1px_3px_rgba(0,0,0,0.03)]">
              <main
                ref={mainRef}
                className="app-main relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-y-contain"
              >
                {view === "join" && joinToken ? (
                  <JoinScreen token={joinToken} />
                ) : view === "admin" ? (
                  <ProfileView />
                ) : view === "settings" ? (
                  <Suspense fallback={<LoadingView />}>
                    <SettingsView />
                  </Suspense>
                ) : view === "profile" ? (
                  <ProfileView />
                ) : view === "projects" ? (
                  <ProjectsHomeView key={user?.id} />
                ) : view === "search" ? (
                  <SearchView />
                ) : view === "links" ? (
                  <LinksHomeView />
                ) : view === "notes" ? (
                  <NotesHomeView />
                ) : view === "note" && currentNoteId !== null ? (
                  <Suspense fallback={<LoadingView />}>
                    <NoteView key={currentNoteId} noteId={currentNoteId} />
                  </Suspense>
                ) : view === "custom-view" && customView ? (
                  <SmartView key={`view:${customView.id}`} mode="custom" customView={customView} onOpenProjects={() => actions.selectView("projects")} />
                ) : view === "today" || view === "upcoming" || view === "all" || view === "assigned" ? (
                  <SmartView key={view} mode={view} onOpenProjects={() => actions.selectView("projects")} />
                ) : project ? (
                  <ProjectView key={project.id} project={project} onOpenProjects={() => actions.selectView("projects")} />
                ) : (
                  <ProjectsHomeView key={user?.id} />
                )}
              </main>
            </div>

            <TaskDetailPane />
          </div>

          {/* Shared actions and routes, styled as an iOS dock or an Android navigation bar. */}
          {showMobileDock && (
            <>
              <div aria-hidden="true" className="mobile-glass-dock-backdrop md:hidden" />
              <div className="mobile-glass-dock md:hidden">
                <nav className="mobile-glass-tabs liquid-glass" aria-label={t("nav.mobile", locale)}>
                  {mobileTabs.map(({ view: tab, label, Icon }) => {
                    if (isAndroidMobile && tab === "links") return null;
                    const selected = tab === "projects" ? inProjectsStack : tab === "profile" ? inProfileStack : view === tab;
                    return (
                      <button
                        key={tab}
                        type="button"
                        className="mobile-glass-tab"
                        aria-label={t(label, locale)}
                        aria-current={selected ? "page" : undefined}
                        onClick={() => actions.selectView(tab)}
                      >
                        <span className="mobile-tab-icon relative inline-flex" aria-hidden="true">
                          <Icon />
                          {tab === "profile" && user?.guest && (
                            <span className="absolute -top-0.5 -right-1 size-2 rounded-full bg-warning" />
                          )}
                        </span>
                        <span className="mobile-tab-label" aria-hidden="true">{t(label, locale)}</span>
                      </button>
                    );
                  })}
                </nav>
                <button
                  type="button"
                  disabled={mobileActionKind === "task" && !hasActiveProject}
                  aria-label={
                    mobileActionKind === "settings"
                      ? t("settings.title", locale)
                      : mobileActionKind === "create" ? t("capture.create", locale)
                        : mobileActionKind === "note" ? t("notes.new", locale)
                        : mobileActionKind === "link" ? t("links.new", locale) : t("task.new", locale)
                  }
                  onClick={() =>
                    mobileActionKind === "settings"
                      ? actions.openSettings()
                      : mobileActionKind === "note"
                        ? void actions.createNote(null)
                        : mobileActionKind === "link" ? actions.openLinkComposer() : actions.setCaptureOpen(true)
                  }
                  className={cn("mobile-glass-fab liquid-glass", view === "settings" && "app-action-current")}
                  data-action-kind={mobileActionKind}
                >
                  {mobileActionKind === "settings" ? (
                    <SettingsIcon aria-hidden="true" />
                  ) : mobileActionKind === "note" ? (
                    <SquarePenIcon aria-hidden="true" />
                  ) : (
                    <PlusIcon aria-hidden="true" />
                  )}
                  {mobileActionKind !== "settings" && (
                    <span className="android-only" aria-hidden="true">
                      {t(mobileActionKind === "create" ? "capture.create" : mobileActionKind === "note" ? "notes.new" : mobileActionKind === "link" ? "links.new" : "task.new", locale)}
                    </span>
                  )}
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {isMobile && user && !onboardingOpen && <MobileCapture key={user.id} userId={user.id} />}
      <ProjectDialogs />
      {user && <LinkComposerDialog />}
      {!isMobile && <CommandPalette />}
      <ShortcutsDialog />
      <UpdateBanner />
      <Toaster />
      <ConfirmDialog />
    </>
  );
}

/** The share, rename, settings and transfer dialogs, opened for any project by `actions.openDialog()`. */
function ProjectDialogs() {
  const { dialog, projects } = useStore();
  // Keep showing the last dialog's project while it animates closed.
  const [shown, setShown] = useState<ProjectDialog | null>(dialog);
  if (dialog && dialog !== shown) setShown(dialog);
  // If the project is deleted or left while its dialog is open, keep the last copy so the dialog
  // can animate closed instead of vanishing, then put focus on the current project's heading.
  const [lastProject, setLastProject] = useState<Project | undefined>(undefined);
  const liveProject = shown ? projects.get(shown.projectId) : undefined;
  if (liveProject && liveProject !== lastProject) setLastProject(liveProject);
  const project = liveProject ?? (shown && lastProject?.id === shown.projectId ? lastProject : undefined);
  if (!shown || !project) return null;

  const open = dialog !== null && liveProject !== undefined;
  const onOpenChange = (next: boolean) => !next && actions.closeDialog();
  const onClosed = () => {
    if (!liveProject) document.querySelector<HTMLElement>("main h1")?.focus();
  };
  return shown.kind === "share" ? (
    <ShareDialog key={project.id} project={project} open={open} onOpenChange={onOpenChange} onClosed={onClosed} />
  ) : shown.kind === "settings" ? (
    <Suspense fallback={null}>
      <ProjectSettingsDialog key={project.id} project={project} open={open} onOpenChange={onOpenChange} onClosed={onClosed} />
    </Suspense>
  ) : shown.kind === "transfer-leave" ? (
    <TransferOwnerDialog key={project.id} project={project} open={open} onOpenChange={onOpenChange} onClosed={onClosed} />
  ) : (
    <NameDialog
      key={project.id}
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      title="Rename project"
      submitLabel="Save"
      initialValue={project.name}
      onSubmit={(name) => actions.renameProject(project.id, name)}
    />
  );
}

/**
 * Desktop sidebar (md+), collapsible with its button or ⌘B / Ctrl+B. It slides closed by animating
 * its width; the inner column keeps its width so the content doesn't reflow, and `inert` takes the
 * hidden links out of the tab order and away from screen readers.
 */
function DesktopSidebar() {
  const collapsed = useSidebarCollapsed();
  useShortcut(SIDEBAR_SHORTCUT, toggleSidebarKeepingFocus, { description: "Toggle sidebar" });
  return (
    <aside
      data-sidebar
      inert={collapsed}
      aria-hidden={collapsed || undefined}
      className={cn(
        "app-sidebar relative hidden shrink-0 overflow-hidden transition-[width] duration-200 ease-out motion-reduce:transition-none md:block",
        collapsed ? "w-0" : "w-60",
      )}
    >
      <div className="h-full w-60">
        <Sidebar collapsible />
      </div>
    </aside>
  );
}

/** Stable, quiet placeholder shared by boot and deferred page loading. */
function LoadingView() {
  const locale = useLocale();
  return (
    <div className="loading-view" role="status" aria-label={t("status.loading", locale)}>
      <span className="sr-only">{t("status.loading", locale)}</span>
      <div aria-hidden="true" className="loading-title animate-pulse" />
      <div aria-hidden="true" className="loading-card animate-pulse">
        <div className="loading-line" />
        <div className="loading-line" />
        <div className="loading-line" />
      </div>
    </div>
  );
}
