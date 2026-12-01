import { CalendarIcon, ListIcon, SearchIcon, UserRoundIcon } from "lucide-react";
import { t, useLocale } from "@/lib/i18n";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm";
import { Toaster } from "@/components/ui/toaster";
import { AuthScreen } from "@/components/AuthScreen";
import { CommandPalette } from "@/components/CommandPalette";
import { JoinScreen } from "@/components/JoinScreen";
import { ListsHomeView } from "@/components/ListsHomeView";
import { MobileCapture } from "@/components/MobileCapture";
import { ListView } from "@/components/ListView";
import { NameDialog } from "@/components/NameDialog";
import { ProfileView } from "@/components/ProfileView";
// Loaded on first visit (and warmed up when idle so mobile push transitions never flash a fallback).
const loadSettingsView = () => import("@/components/SettingsView").then((m) => ({ default: m.SettingsView }));
const SettingsView = lazy(loadSettingsView);
const ListSettingsDialog = lazy(() => import("@/components/ListSettingsDialog").then((m) => ({ default: m.ListSettingsDialog })));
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
import { useIsMobile } from "@/lib/media";
import { SIDEBAR_SHORTCUT, toggleSidebarKeepingFocus, useSidebarCollapsed } from "@/lib/sidebar";
import { cn } from "@/lib/utils";
import { TransferOwnerDialog } from "@/components/TransferOwnerDialog";
import { actions, getState, prefsOf, useStore, type ListDialog } from "@/lib/store";
import type { List } from "../../shared/types.ts";

function isEditableElement(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export function App() {
  const { phase, lists, view, currentListId, joinToken, user, onboardingOpen } = useStore();
  const locale = useLocale();
  const isMobile = useIsMobile();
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
  }, [view, currentListId]);

  useShortcut(
    "mod+k",
    () => {
      if (getState().phase !== "ready") return;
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
      if (s.phase !== "ready" || s.dialog || s.commandOpen || s.shortcutsOpen) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableElement(document.activeElement)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;

      if (event.key === "?") {
        event.preventDefault();
        actions.setShortcutsOpen(true);
        return;
      }
      if (event.key === "[" || event.key === "]") {
        const activeLists = [...s.lists.values()].filter((l) => !prefsOf(l.id).archived);
        if (activeLists.length < 2) return;
        event.preventDefault();
        const idx = activeLists.findIndex((l) => l.id === s.currentListId);
        const step = event.key === "[" ? -1 : 1;
        const next = activeLists[(idx + step + activeLists.length) % activeLists.length]!;
        actions.selectList(next.id);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const list = currentListId === null ? undefined : lists.get(currentListId);
  const inListsStack = view === "lists" || view === "list" || view === "upcoming" || view === "all" || view === "assigned";
  const inProfileStack = view === "profile" || view === "settings";

  return (
    <>
      {phase === "loading" ? (
        <LoadingView />
      ) : phase === "signed-out" ? (
        <AuthScreen />
      ) : onboardingOpen ? (
        <GuestOnboarding />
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
                ) : view === "settings" ? (
                  <Suspense fallback={<LoadingView />}>
                    <SettingsView />
                  </Suspense>
                ) : view === "profile" ? (
                  <ProfileView />
                ) : view === "lists" ? (
                  <ListsHomeView />
                ) : view === "search" ? (
                  <SearchView />
                ) : view === "today" || view === "upcoming" || view === "all" || view === "assigned" ? (
                  <SmartView key={view} mode={view} onOpenLists={() => actions.selectView("lists")} />
                ) : list ? (
                  <ListView key={list.id} list={list} onOpenLists={() => actions.selectView("lists")} />
                ) : (
                  <ListsHomeView />
                )}
              </main>
            </div>

            <TaskDetailPane />
          </div>

          {/* Mobile: subtle edge veil + unified 4-tab Floating Liquid Glass Dock (Lists · Today · Search · Profile) */}
          <div aria-hidden="true" className="mobile-glass-dock-backdrop md:hidden" />
          <div className="mobile-glass-dock md:hidden">
            <nav className="mobile-glass-tabs liquid-glass" aria-label={t("nav.mobile", locale)}>
              <button
                type="button"
                className="mobile-glass-tab"
                aria-current={inListsStack ? "page" : undefined}
                onClick={() => actions.selectView("lists")}
              >
                <ListIcon aria-hidden="true" />
                <span>{t("nav.lists", locale)}</span>
              </button>
              <button
                type="button"
                className="mobile-glass-tab"
                aria-current={view === "today" ? "page" : undefined}
                onClick={() => actions.selectView("today")}
              >
                <CalendarIcon aria-hidden="true" />
                <span>{t("nav.today", locale)}</span>
              </button>
              <button
                type="button"
                className="mobile-glass-tab"
                aria-current={view === "search" ? "page" : undefined}
                onClick={() => actions.selectView("search")}
              >
                <SearchIcon aria-hidden="true" />
                <span>{t("nav.searchShort", locale)}</span>
              </button>
              <button
                type="button"
                className="mobile-glass-tab"
                aria-current={inProfileStack ? "page" : undefined}
                onClick={() => actions.selectView("profile")}
              >
                <span className="relative inline-flex">
                  <UserRoundIcon aria-hidden="true" />
                  {user?.guest && (
                    <span
                      aria-hidden="true"
                      className="absolute -top-0.5 -right-1 size-2 rounded-full bg-warning"
                    />
                  )}
                </span>
                <span>{t("nav.profile", locale)}</span>
              </button>
            </nav>
          </div>
        </div>
      )}
      {isMobile && user && !onboardingOpen && <MobileCapture key={user.id} userId={user.id} />}
      <ListDialogs />
      {!isMobile && <CommandPalette />}
      <ShortcutsDialog />
      <UpdateBanner />
      <Toaster />
      <ConfirmDialog />
    </>
  );
}

/** The share, rename, settings and transfer dialogs, opened for any list by `actions.openDialog()`. */
function ListDialogs() {
  const { dialog, lists } = useStore();
  // Keep showing the last dialog's list while it animates closed.
  const [shown, setShown] = useState<ListDialog | null>(dialog);
  if (dialog && dialog !== shown) setShown(dialog);
  // If the list is deleted or left while its dialog is open, keep the last copy so the dialog
  // can animate closed instead of vanishing, then put focus on the current list's heading.
  const [lastList, setLastList] = useState<List | undefined>(undefined);
  const liveList = shown ? lists.get(shown.listId) : undefined;
  if (liveList && liveList !== lastList) setLastList(liveList);
  const list = liveList ?? (shown && lastList?.id === shown.listId ? lastList : undefined);
  if (!shown || !list) return null;

  const open = dialog !== null && liveList !== undefined;
  const onOpenChange = (next: boolean) => !next && actions.closeDialog();
  const onClosed = () => {
    if (!liveList) document.querySelector<HTMLElement>("main h1")?.focus();
  };
  return shown.kind === "share" ? (
    <ShareDialog key={list.id} list={list} open={open} onOpenChange={onOpenChange} onClosed={onClosed} />
  ) : shown.kind === "settings" ? (
    <Suspense fallback={null}>
      <ListSettingsDialog key={list.id} list={list} open={open} onOpenChange={onOpenChange} onClosed={onClosed} />
    </Suspense>
  ) : shown.kind === "transfer-leave" ? (
    <TransferOwnerDialog key={list.id} list={list} open={open} onOpenChange={onOpenChange} onClosed={onClosed} />
  ) : (
    <NameDialog
      key={list.id}
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      title="Rename list"
      submitLabel="Save"
      initialValue={list.name}
      onSubmit={(name) => actions.renameList(list.id, name)}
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
