import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Avatar, AvatarFallback } from "@ui-sdk/react/avatar";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import {
  createMenuController,
  Menu,
  MenuContent,
  MenuContextTrigger,
  MenuItem,
  MenuItemIcon,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "@ui-sdk/react/menu";
import {
  ArchiveIcon,
  CalendarDaysIcon,
  CalendarIcon,
  ChevronRightIcon,
  GripVerticalIcon,
  KeyRoundIcon,
  KeyboardIcon,
  LanguagesIcon,
  ListTodoIcon,
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  MoreHorizontalIcon,
  PanelLeftCloseIcon,
  PlusIcon,
  Rows3Icon,
  SearchIcon,
  SunIcon,
  SunMoonIcon,
  UserCheckIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { ListMenuItems, runListAction } from "@/components/ListMenu";
import { confirm } from "@/components/ui/confirm";
import { NameDialog } from "@/components/NameDialog";
import type { Density, Theme } from "@/lib/appearance";
import { isDueTodayOrOverdue, isUpcoming } from "@/lib/dates";
import { setLocale, t, useLocale, type Locale } from "@/lib/i18n";
import { toggleSidebarKeepingFocus } from "@/lib/sidebar";
import { actions, prefsOf, useStore, type ConnectionStatus } from "@/lib/store";
import { cn, initials } from "@/lib/utils";
import type { List } from "../../../shared/types.ts";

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

/** Lists navigation. Rendered in the desktop sidebar and inside the mobile drawer. */
export function Sidebar({ onNavigate, collapsible = false }: { onNavigate?: () => void; collapsible?: boolean }) {
  const { lists, tasks, prefs, lastSeen, view, currentListId, user, status, pendingOps } = useStore();
  const locale = useLocale();
  const [creating, setCreating] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  // One menu for every row; each row's triggers pass the row's list as the payload.
  const [listMenu] = useState(() => createMenuController<List>());
  const navListRef = useRef<HTMLDivElement>(null);
  const [draggingListId, setDraggingListId] = useState<number | null>(null);
  const [dropList, setDropList] = useState<{ id: number; edge: "before" | "after" } | null>(null);
  const dropListRef = useRef(dropList);
  dropListRef.current = dropList;

  const { activeLists, archivedLists, hasSharedList } = useMemo(() => {
    const active: List[] = [];
    const archived: List[] = [];
    let shared = false;
    for (const l of lists.values()) {
      if (l.members.length > 1) shared = true;
      if (prefsOf(l.id).archived) archived.push(l);
      else active.push(l);
    }
    return { activeLists: active, archivedLists: archived, hasSharedList: shared };
  }, [lists, prefs]);

  const { openCounts, todayCount, upcomingCount, assignedCount, unreadLists } = useMemo(() => {
    const counts = new Map<number, number>();
    const unread = new Set<number>();
    let today = 0;
    let upcoming = 0;
    let assigned = 0;
    for (const t of tasks.values()) {
      const list = lists.get(t.listId);
      const isShared = (list?.members.length ?? 0) > 1;
      if (isShared && !(view === "list" && currentListId === t.listId)) {
        const seenAt = lastSeen.get(t.listId) ?? 0;
        const actor = t.done ? t.completedBy : t.createdBy;
        if (t.updatedAt > seenAt && actor !== user?.id) unread.add(t.listId);
      }
      if (t.done) continue;
      counts.set(t.listId, (counts.get(t.listId) ?? 0) + 1);
      if (isDueTodayOrOverdue(t.dueDate)) today++;
      if (isUpcoming(t.dueDate, 7)) upcoming++;
      if (user && t.assignedTo === user.id) assigned++;
    }
    return { openCounts: counts, todayCount: today, upcomingCount: upcoming, assignedCount: assigned, unreadLists: unread };
  }, [tasks, lists, lastSeen, view, currentListId, user]);

  function startListDrag(list: List, event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || activeLists.length < 2) return;
    event.preventDefault();
    setDraggingListId(list.id);
    setDropList(null);

    const onMove = (e: PointerEvent) => {
      const container = navListRef.current;
      if (!container) return;
      const rows = [...container.querySelectorAll<HTMLElement>("[data-sidebar-list-id]")];
      let hit: { id: number; edge: "before" | "after" } | null = null;
      for (const el of rows) {
        const rect = el.getBoundingClientRect();
        if (e.clientY >= rect.top && e.clientY <= rect.bottom) {
          const id = Number(el.dataset.sidebarListId);
          if (id !== list.id) {
            hit = { id, edge: e.clientY < rect.top + rect.height / 2 ? "before" : "after" };
          }
          break;
        }
      }
      setDropList(hit);
    };

    const onEnd = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      const drop = dropListRef.current;
      setDraggingListId(null);
      setDropList(null);
      if (!drop) return;
      const ids = activeLists.map((l) => l.id).filter((id) => id !== list.id);
      const idx = ids.indexOf(drop.id);
      if (idx < 0) return;
      ids.splice(drop.edge === "before" ? idx : idx + 1, 0, list.id);
      void actions.reorderLists([...ids, ...archivedLists.map((l) => l.id)]);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  }

  function moveListByKey(list: List, direction: -1 | 1) {
    const ids = activeLists.map((l) => l.id);
    const idx = ids.indexOf(list.id);
    const nextIdx = idx + direction;
    if (idx < 0 || nextIdx < 0 || nextIdx >= ids.length) return;
    ids.splice(idx, 1);
    ids.splice(nextIdx, 0, list.id);
    void actions.reorderLists([...ids, ...archivedLists.map((l) => l.id)]);
  }

  return (
    <div className="flex h-full flex-col gap-3 p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
      <div className="flex items-center gap-2 px-2 pt-1">
        <img src="/icon.svg" alt="" className="size-6" />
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

      <nav aria-label="Lists" className="flex flex-1 flex-col gap-0.5 overflow-y-auto">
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
          {hasSharedList && (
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

        <div className="flex items-center justify-between px-2 pb-1 text-xs font-medium text-muted-foreground">
          {t("nav.lists", locale)}
          <Button variant="ghost" size="icon-sm" className="size-6" aria-label={t("nav.newList", locale)} onClick={() => setCreating(true)}>
            <PlusIcon />
          </Button>
        </div>

        <div ref={navListRef} className="flex flex-col gap-0.5">
          {activeLists.map((l) => (
            <ListRow
              key={l.id}
              list={l}
              menu={listMenu}
              active={view === "list" && l.id === currentListId}
              count={openCounts.get(l.id) ?? 0}
              unread={unreadLists.has(l.id)}
              canReorder={activeLists.length > 1}
              dragState={
                draggingListId === l.id
                  ? "dragging"
                  : dropList?.id === l.id
                    ? dropList.edge === "before"
                      ? "drop-before"
                      : "drop-after"
                    : null
              }
              onDragHandlePointerDown={(e) => startListDrag(l, e)}
              onMoveByKey={(dir) => moveListByKey(l, dir)}
              onSelect={() => {
                actions.selectList(l.id);
                onNavigate?.();
              }}
            />
          ))}
        </div>

        {archivedLists.length > 0 && (
          <Collapsible open={archivedOpen} onOpenChange={setArchivedOpen} className="mt-3">
            <CollapsibleTrigger className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground">
              <ArchiveIcon aria-hidden="true" className="size-3.5" />
              <span>Archived ({archivedLists.length})</span>
            </CollapsibleTrigger>
            <CollapsiblePanel className="mt-0.5 flex flex-col gap-0.5">
              {archivedLists.map((l) => (
                <ListRow
                  key={l.id}
                  list={l}
                  menu={listMenu}
                  active={view === "list" && l.id === currentListId}
                  count={openCounts.get(l.id) ?? 0}
                  unread={false}
                  canReorder={false}
                  dragState={null}
                  onSelect={() => {
                    actions.selectList(l.id);
                    onNavigate?.();
                  }}
                />
              ))}
            </CollapsiblePanel>
          </Collapsible>
        )}

        {/* The payload is a snapshot from when the menu opened; read the live list by id instead. */}
        <Menu
          controller={listMenu}
          onAction={(value) => void runListAction(lists.get(listMenu.getPayload()?.id ?? -1), value)}
        >
          <MenuContent<List> collisionPadding={8}>
            {(s) => {
              const live = s.payload && lists.get(s.payload.id);
              return live && <ListMenuItems list={live} />;
            }}
          </MenuContent>
        </Menu>
      </nav>

      {user && (
        <div className="flex items-center gap-2 rounded-md border p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <Avatar className="size-8">
            <AvatarFallback className="text-xs">{initials(user.username)}</AvatarFallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium">@{user.username}</span>
            {user.guest && <span className="text-xs text-muted-foreground">Guest account</span>}
          </div>
          <AccountMenu />
        </div>
      )}

      <NameDialog
        open={creating}
        onOpenChange={setCreating}
        title="New list"
        submitLabel="Create list"
        onSubmit={async (name) => {
          await actions.createList(name);
          onNavigate?.();
        }}
      />
    </div>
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
        "flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm transition-colors outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring",
        active && "bg-muted font-medium",
      )}
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="flex-1 truncate">{label}</span>
      {count > 0 && <span className="pr-1 text-xs text-muted-foreground tabular-nums">{count}</span>}
    </button>
  );
}

type ListRowProps = {
  list: List;
  menu: ReturnType<typeof createMenuController<List>>;
  active: boolean;
  count: number;
  unread: boolean;
  canReorder: boolean;
  dragState: "dragging" | "drop-before" | "drop-after" | null;
  onDragHandlePointerDown?: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onMoveByKey?: (direction: -1 | 1) => void;
  onSelect: () => void;
};

/** A sidebar row: navigates on click, opens the list menu on right-click, long press, Shift+F10 or its ⋯. */
function ListRow({
  list,
  menu,
  active,
  count,
  unread,
  canReorder,
  dragState,
  onDragHandlePointerDown,
  onMoveByKey,
  onSelect,
}: ListRowProps) {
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
      payload={list}
      data-sidebar-list-id={list.id}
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
          aria-label={`Reorder ${list.name}`}
          title="Drag to reorder (or Alt+↑/↓)"
          onPointerDown={onDragHandlePointerDown}
          className="absolute left-0.5 z-10 hidden size-5 touch-none cursor-grab items-center justify-center rounded text-muted-foreground/60 opacity-0 transition-opacity hover:text-foreground active:cursor-grabbing pointer-fine:flex pointer-fine:group-hover:opacity-100"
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
          "flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 pr-9 text-left text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring",
          canReorder && "pointer-fine:group-hover:pl-6",
          active && "bg-muted font-medium",
        )}
      >
        {list.members.length > 1 ? (
          <UsersIcon className="size-4 shrink-0 text-muted-foreground" aria-label="Shared" />
        ) : (
          <ListTodoIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        )}
        <span className="flex-1 truncate">{list.name}</span>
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
        payload={list}
        aria-label={`Options for ${list.name}`}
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

const themes: { value: Theme; label: string; icon: LucideIcon }[] = [
  { value: "system", label: "System", icon: MonitorIcon },
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
];

const densities: { value: Density; label: string }[] = [
  { value: "comfortable", label: "Comfortable" },
  { value: "compact", label: "Compact" },
];

function AccountMenu() {
  const { theme, density, user } = useStore();
  const locale = useLocale();

  async function signOut() {
    // A guest has no password, so signing out means losing the account for good.
    if (
      user?.guest &&
      !(await confirm({
        title: "Sign out of this guest account?",
        description: `@${user.username} has no password, so you won't be able to sign back in. Its lists and tasks stay with anyone you shared them with.`,
        action: "Sign out",
        destructive: true,
      }))
    ) {
      return;
    }
    await actions.signOut();
  }

  return (
    <Menu
      onAction={(value) => {
        if (value === "logout") void signOut();
        else if (value === "tokens") actions.setTokensOpen(true);
        else if (value === "shortcuts") actions.setShortcutsOpen(true);
      }}
    >
      <MenuTrigger aria-label="Account" className={buttonVariants({ variant: "ghost", size: "icon-sm" })}>
        <MoreHorizontalIcon />
      </MenuTrigger>
      <MenuContent side="top" align="end" collisionPadding={8}>
        <MenuSub>
          <SubTrigger icon={SunMoonIcon} label={t("account.theme", locale)} />
          <MenuSubContent collisionPadding={8}>
            <MenuRadioGroup name="theme" value={theme} onValueChange={actions.setTheme}>
              {themes.map(({ value, label, icon: Icon }) => (
                <MenuRadioItem key={value} value={value}>
                  <MenuItemIndicator />
                  <MenuItemIcon>
                    <Icon />
                  </MenuItemIcon>
                  {label}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuSubContent>
        </MenuSub>
        <MenuSub>
          <SubTrigger icon={Rows3Icon} label={t("account.density", locale)} />
          <MenuSubContent collisionPadding={8}>
            <MenuRadioGroup name="density" value={density} onValueChange={actions.setDensity}>
              {densities.map(({ value, label }) => (
                <MenuRadioItem key={value} value={value}>
                  <MenuItemIndicator />
                  {label}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuSubContent>
        </MenuSub>
        <MenuSub>
          <SubTrigger icon={LanguagesIcon} label={t("account.language", locale)} />
          <MenuSubContent collisionPadding={8}>
            <MenuRadioGroup name="locale" value={locale} onValueChange={(v) => setLocale(v as Locale)}>
              <MenuRadioItem value="en">
                <MenuItemIndicator />
                English
              </MenuRadioItem>
              <MenuRadioItem value="es">
                <MenuItemIndicator />
                Español
              </MenuRadioItem>
            </MenuRadioGroup>
          </MenuSubContent>
        </MenuSub>
        <MenuSeparator />
        <MenuItem value="tokens">
          <MenuItemIcon>
            <KeyRoundIcon />
          </MenuItemIcon>
          {t("account.apiTokens", locale)}
        </MenuItem>
        <MenuItem value="shortcuts">
          <MenuItemIcon>
            <KeyboardIcon />
          </MenuItemIcon>
          {t("account.shortcuts", locale)}
        </MenuItem>
        <MenuSeparator />
        <MenuItem value="logout">
          <MenuItemIcon>
            <LogOutIcon />
          </MenuItemIcon>
          {t("account.signOut", locale)}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

function SubTrigger({ icon: Icon, label }: { icon: LucideIcon; label: string }) {
  return (
    <MenuSubTrigger className="after:hidden">
      <MenuItemIcon>
        <Icon />
      </MenuItemIcon>
      {label}
      <MenuItemIcon mirror className="ml-auto text-muted-foreground">
        <ChevronRightIcon />
      </MenuItemIcon>
    </MenuSubTrigger>
  );
}
