import { CalendarIcon, ListIcon, SearchIcon } from "lucide-react";
import { useInstalledPhone } from "@/lib/installed";
import { t, useLocale } from "@/lib/i18n";
import { lazy, Suspense, useEffect, useState } from "react";
import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle, DrawerClose, DrawerHandle } from "@ui-sdk/react/drawer";
import { ConfirmDialog } from "@/components/ui/confirm";
import { Toaster } from "@/components/ui/toaster";
import { AuthScreen } from "@/components/AuthScreen";
import { CommandPalette } from "@/components/CommandPalette";
import { JoinScreen } from "@/components/JoinScreen";
import { MobileCapture } from "@/components/MobileCapture";
import { ListView } from "@/components/ListView";
import { NameDialog } from "@/components/NameDialog";
// Loaded on first visit: the photo cropper and the settings sections are heavy and rarely used.
const SettingsView = lazy(() => import("@/components/SettingsView").then((m) => ({ default: m.SettingsView })));
const ListSettingsDialog = lazy(() => import("@/components/ListSettingsDialog").then((m) => ({ default: m.ListSettingsDialog })));
import { ShareDialog } from "@/components/ShareDialog";
import { ShortcutsDialog } from "@/components/ShortcutsDialog";
import { Sidebar } from "@/components/Sidebar";
import { SmartView } from "@/components/SmartView";
import { useShortcut } from "@ui-sdk/react/shortcuts";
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
  const { phase, lists, view, currentListId, joinToken, user } = useStore();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const locale = useLocale();
  const installedPhone = useInstalledPhone();

  useEffect(() => {
    void actions.boot();
  }, []);

  useShortcut(
    "mod+k",
    () => {
      if (getState().phase !== "ready") return;
      actions.setCommandOpen(!getState().commandOpen);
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

  return (
    <>
      {phase === "loading" ? <LoadingView /> : phase === "signed-out" ? (
        <AuthScreen />
      ) : (
        <div className="app-shell relative flex h-full flex-col overflow-hidden md:flex-row">
          {/* Desktop: fixed sidebar */}
          <DesktopSidebar />

          {/* Mobile: the same sidebar as a swipeable drawer */}
          <Drawer side={installedPhone ? "bottom" : "left"} open={drawerOpen} onOpenChange={setDrawerOpen}>
            <DrawerBackdrop className="bg-black/40" />
            <DrawerContent className={installedPhone ? "installed-list-sheet" : "h-full w-72 max-w-[85vw] gap-0 rounded-r-xl p-0"}>
              {installedPhone && <div className="installed-sheet-header">
                <DrawerHandle aria-label={t("nav.lists", locale)} />
                <DrawerClose className="app-button" aria-label={locale === "es" ? "Cerrar listas" : "Close lists"}>{locale === "es" ? "Listo" : "Done"}</DrawerClose>
              </div>}
              <DrawerTitle className="sr-only">{t("nav.lists", locale)}</DrawerTitle>
              <Sidebar onNavigate={() => setDrawerOpen(false)} />
            </DrawerContent>
          </Drawer>

          <main className="app-main relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-y-contain">
            {view === "join" && joinToken ? (
              <JoinScreen token={joinToken} />
            ) : view === "settings" ? (
              <Suspense fallback={<LoadingView />}>
                <SettingsView />
              </Suspense>
            ) : view === "today" || view === "upcoming" || view === "assigned" ? (
              <SmartView mode={view} onOpenLists={() => setDrawerOpen(true)} />
            ) : list ? (
              <ListView key={list.id} list={list} onOpenLists={() => setDrawerOpen(true)} />
            ) : (
              <p className="p-10 text-center text-sm text-muted-foreground">Create a list to get started.</p>
            )}
          </main>
          {user && <div className="mobile-capture-bar md:hidden"><MobileCapture key={user.id} userId={user.id} /></div>}
          <nav className="mobile-navigation md:hidden" aria-label={t("nav.mobile", locale)}>
            <button type="button" aria-current={view === "today" ? "page" : undefined} onClick={() => actions.selectView("today")}>
              <CalendarIcon aria-hidden="true" /><span>{t("nav.today", locale)}</span>
            </button>
            <button type="button" aria-expanded={drawerOpen} onClick={() => setDrawerOpen(true)}>
              <ListIcon aria-hidden="true" /><span>{t("nav.lists", locale)}</span>
            </button>
            <button type="button" onClick={() => actions.setCommandOpen(true)}>
              <SearchIcon aria-hidden="true" /><span>{t("nav.search", locale)}</span>
            </button>
          </nav>
        </div>
      )}
      <ListDialogs />
      <CommandPalette />
      <ShortcutsDialog />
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
        "relative hidden shrink-0 overflow-hidden bg-muted/40 transition-[width] duration-200 ease-out motion-reduce:transition-none md:block",
        collapsed ? "w-0" : "w-64 border-r",
      )}
    >
      <div className="h-full w-64">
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
      <span>{t("status.loading", locale)}</span>
      <div aria-hidden="true" className="loading-line" />
      <div aria-hidden="true" className="loading-line" />
      <div aria-hidden="true" className="loading-line" />
    </div>
  );
}
