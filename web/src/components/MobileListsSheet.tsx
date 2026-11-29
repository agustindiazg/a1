import { useMemo, useState } from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "@ui-sdk/react/collapsible";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerDescription, DrawerHandle, DrawerTitle } from "@ui-sdk/react/drawer";
import { createMenuController, Menu, MenuContent, MenuTrigger } from "@ui-sdk/react/menu";
import {
  ArchiveIcon,
  CalendarDaysIcon,
  CalendarIcon,
  ChevronRightIcon,
  LogOutIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SettingsIcon,
  UserCheckIcon,
  UsersIcon,
} from "lucide-react";
import { ListGlyph } from "@/components/ListGlyph";
import { ListMenuItems, runListAction } from "@/components/ListMenu";
import { NameDialog } from "@/components/NameDialog";
import { ConnectionBadge } from "@/components/Sidebar";
import { buttonVariants } from "@/components/ui/button";
import { UserAvatar } from "@/components/ui/user-avatar";
import { isDueTodayOrOverdue, isUpcoming } from "@/lib/dates";
import { t, tf, useLocale } from "@/lib/i18n";
import { listColorVar } from "@/lib/list-style";
import { actions, displayName, prefsOf, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { List } from "../../../shared/types.ts";

/** Purpose-built iOS-style Lists sheet for mobile: Reminders-style smart tiles + inset grouped lists. */
export function MobileListsSheet({ onNavigate }: { onNavigate: () => void }) {
  const { lists, tasks, prefs, lastSeen, view, currentListId, user, status, pendingOps } = useStore();
  const locale = useLocale();
  const [creating, setCreating] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [guestSignOutOpen, setGuestSignOutOpen] = useState(false);
  const [listMenu] = useState(() => createMenuController<List>());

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
    for (const task of tasks.values()) {
      const list = lists.get(task.listId);
      const isShared = (list?.members.length ?? 0) > 1;
      if (isShared && !(view === "list" && currentListId === task.listId)) {
        const seenAt = lastSeen.get(task.listId) ?? 0;
        const actor = task.done ? task.completedBy : task.createdBy;
        if (task.updatedAt > seenAt && actor !== user?.id) unread.add(task.listId);
      }
      if (task.done) continue;
      counts.set(task.listId, (counts.get(task.listId) ?? 0) + 1);
      if (isDueTodayOrOverdue(task.dueDate)) today++;
      if (isUpcoming(task.dueDate, 7)) upcoming++;
      if (user && task.assignedTo === user.id) assigned++;
    }
    return { openCounts: counts, todayCount: today, upcomingCount: upcoming, assignedCount: assigned, unreadLists: unread };
  }, [tasks, lists, lastSeen, view, currentListId, user]);

  function openSettings(section: "account" | null = null) {
    actions.openSettings(section);
    onNavigate();
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Sheet drag handle & iOS header */}
      <div className="flex flex-col items-center pt-2 pb-1">
        <DrawerHandle aria-label={t("nav.lists", locale)} />
      </div>
      <div className="flex items-center justify-between gap-2 px-5 pt-1 pb-3">
        <DrawerTitle className="text-[22px] font-bold tracking-[-0.025em]">{t("nav.lists", locale)}</DrawerTitle>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="inline-flex size-9 items-center justify-center rounded-full bg-[var(--app-surface)] text-[var(--app-tint)] active:opacity-60"
            aria-label={t("nav.newList", locale)}
            onClick={() => setCreating(true)}
          >
            <PlusIcon aria-hidden="true" className="size-5 stroke-[2.2]" />
          </button>
          <DrawerClose className="px-2 py-1 text-[16px] font-semibold text-[var(--app-tint)] active:opacity-60">
            {t("lists.done", locale)}
          </DrawerClose>
        </div>
      </div>

      {/* Scrollable iOS grouped body */}
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-y-contain px-4 pb-6">
        {(status !== "live" || pendingOps > 0) && (
          <div className="flex px-1">
            <ConnectionBadge status={status} pendingOps={pendingOps} className="ml-0" />
          </div>
        )}

        {/* Smart views 2-column grid */}
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            className="ios-smart-tile"
            aria-current={view === "today" ? "page" : undefined}
            onClick={() => {
              actions.selectView("today");
              onNavigate();
            }}
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex size-8 items-center justify-center rounded-full bg-[var(--app-tint)] text-white">
                <CalendarIcon aria-hidden="true" className="size-4.5 stroke-[2.1]" />
              </span>
              <span className="text-[24px] leading-none font-bold tracking-tight tabular-nums">{todayCount}</span>
            </div>
            <span className="text-[14px] font-semibold text-muted-foreground">{t("nav.today", locale)}</span>
          </button>

          <button
            type="button"
            className="ios-smart-tile"
            aria-current={view === "upcoming" ? "page" : undefined}
            onClick={() => {
              actions.selectView("upcoming");
              onNavigate();
            }}
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex size-8 items-center justify-center rounded-full bg-[var(--list-red)] text-white">
                <CalendarDaysIcon aria-hidden="true" className="size-4.5 stroke-[2.1]" />
              </span>
              <span className="text-[24px] leading-none font-bold tracking-tight tabular-nums">{upcomingCount}</span>
            </div>
            <span className="text-[14px] font-semibold text-muted-foreground">{t("nav.upcoming", locale)}</span>
          </button>

          {hasSharedList && (
            <button
              type="button"
              className="ios-smart-tile col-span-2"
              aria-current={view === "assigned" ? "page" : undefined}
              onClick={() => {
                actions.selectView("assigned");
                onNavigate();
              }}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex size-8 items-center justify-center rounded-full bg-[var(--list-purple)] text-white">
                    <UserCheckIcon aria-hidden="true" className="size-4.5 stroke-[2.1]" />
                  </span>
                  <span className="text-[15px] font-semibold text-foreground">{t("nav.assigned", locale)}</span>
                </div>
                <span className="text-[20px] leading-none font-bold tracking-tight tabular-nums">{assignedCount}</span>
              </div>
            </button>
          )}
        </div>

        {/* My lists inset grouped card */}
        <section className="flex flex-col gap-2">
          <h3 className="px-2 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase">
            {t("lists.myLists", locale)}
          </h3>
          <div className="ios-grouped-card">
            {activeLists.map((l) => (
              <MobileListRow
                key={l.id}
                list={l}
                menu={listMenu}
                active={view === "list" && l.id === currentListId}
                count={openCounts.get(l.id) ?? 0}
                unread={unreadLists.has(l.id)}
                onSelect={() => {
                  actions.selectList(l.id);
                  onNavigate();
                }}
              />
            ))}
          </div>
        </section>

        {/* Archived lists */}
        {archivedLists.length > 0 && (
          <Collapsible open={archivedOpen} onOpenChange={setArchivedOpen} className="flex flex-col gap-2">
            <CollapsibleTrigger className="flex items-center gap-1.5 px-2 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase">
              <ArchiveIcon aria-hidden="true" className="size-3.5" />
              <span>
                {t("nav.archived", locale)} ({archivedLists.length})
              </span>
            </CollapsibleTrigger>
            <CollapsiblePanel>
              <div className="ios-grouped-card">
                {archivedLists.map((l) => (
                  <MobileListRow
                    key={l.id}
                    list={l}
                    menu={listMenu}
                    active={view === "list" && l.id === currentListId}
                    count={openCounts.get(l.id) ?? 0}
                    unread={false}
                    onSelect={() => {
                      actions.selectList(l.id);
                      onNavigate();
                    }}
                  />
                ))}
              </div>
            </CollapsiblePanel>
          </Collapsible>
        )}

        {/* Account & Settings grouped card */}
        {user && (
          <section className="mt-auto pt-2">
            <div className="ios-grouped-card">
              <div className="ios-grouped-row flex items-center gap-3 px-3.5 py-3">
                <UserAvatar user={user} size="md" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-[15px] font-semibold">{displayName(user)}</span>
                  {user.guest ? (
                    <span className="truncate text-[13px] text-muted-foreground">
                      {t("guest.label", locale)} ·{" "}
                      <button
                        type="button"
                        aria-label={t("guest.saveItLabel", locale)}
                        onClick={() => openSettings("account")}
                        className="font-medium text-[var(--app-tint)]"
                      >
                        {t("guest.saveIt", locale)}
                      </button>
                    </span>
                  ) : (
                    <span className="truncate text-[13px] text-muted-foreground">@{user.username}</span>
                  )}
                </div>
                <button
                  type="button"
                  aria-label={t("account.signOut", locale)}
                  onClick={() => (user.guest ? setGuestSignOutOpen(true) : void actions.signOut())}
                  className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-muted"
                >
                  <LogOutIcon aria-hidden="true" className="size-4.5" />
                </button>
              </div>
              <button
                type="button"
                onClick={() => openSettings()}
                className="ios-grouped-row flex w-full items-center gap-3 px-3.5 py-3 text-left active:bg-muted/60"
              >
                <span className="inline-flex size-8 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <SettingsIcon aria-hidden="true" className="size-4" />
                </span>
                <span className="flex-1 text-[16px]">{t("account.settings", locale)}</span>
                <ChevronRightIcon aria-hidden="true" className="size-4 text-muted-foreground/60" />
              </button>
            </div>
          </section>
        )}
      </div>

      <Menu
        controller={listMenu}
        presentation="auto"
        onAction={(value) => void runListAction(lists.get(listMenu.getPayload()?.id ?? -1), value)}
      >
        <MenuContent<List> collisionPadding={8}>
          {(s) => {
            const live = s.payload && lists.get(s.payload.id);
            return live && <ListMenuItems list={live} />;
          }}
        </MenuContent>
      </Menu>

      <NameDialog
        open={creating}
        onOpenChange={setCreating}
        title={t("nav.newList", locale)}
        submitLabel={t("nav.createList", locale)}
        onSubmit={async (name) => {
          await actions.createList(name);
          onNavigate();
        }}
      />

      {user && (
        <Drawer side="bottom" open={guestSignOutOpen} onOpenChange={setGuestSignOutOpen}>
          <DrawerBackdrop className="bg-black/35" />
          <DrawerContent className="ios-sheet ios-modal-sheet">
            <div className="flex flex-col items-center pt-2 pb-1">
              <DrawerHandle aria-label={t("common.cancel", locale)} />
            </div>
            <div className="flex flex-col gap-4 px-5 pt-2 pb-5">
              <div className="flex flex-col gap-1.5 text-center">
                <DrawerTitle className="text-[18px] font-semibold tracking-tight">{t("guest.signOutTitle", locale)}</DrawerTitle>
                <DrawerDescription className="text-[14px] leading-relaxed text-muted-foreground">
                  {tf("guest.signOutBody", { name: `@${user.username}` }, locale)}
                </DrawerDescription>
              </div>
              <div className="flex flex-col gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setGuestSignOutOpen(false);
                    openSettings("account");
                  }}
                  className={buttonVariants({ variant: "default", className: "h-12 w-full rounded-2xl text-[16px] font-semibold" })}
                >
                  {t("guest.saveAccount", locale)}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setGuestSignOutOpen(false);
                    void actions.signOut();
                  }}
                  className={buttonVariants({ variant: "destructive", className: "h-12 w-full rounded-2xl text-[16px] font-semibold" })}
                >
                  {t("guest.signOutAnyway", locale)}
                </button>
                <DrawerClose className={buttonVariants({ variant: "secondary", className: "h-12 w-full rounded-2xl text-[16px] font-medium" })}>
                  {t("common.cancel", locale)}
                </DrawerClose>
              </div>
            </div>
          </DrawerContent>
        </Drawer>
      )}
    </div>
  );
}

function MobileListRow({
  list,
  menu,
  active,
  count,
  unread,
  onSelect,
}: {
  list: List;
  menu: ReturnType<typeof createMenuController<List>>;
  active: boolean;
  count: number;
  unread: boolean;
  onSelect: () => void;
}) {
  const locale = useLocale();
  const color = list.color ? listColorVar(list.color) : "var(--app-tint)";

  return (
    <div className={cn("ios-grouped-row flex items-center", active && "bg-[var(--app-accent-soft)]/70")}>
      <button
        type="button"
        aria-current={active ? "page" : undefined}
        onClick={onSelect}
        className="flex min-h-[52px] min-w-0 flex-1 items-center gap-3 py-2.5 pr-1 pl-3.5 text-left active:bg-muted/50"
      >
        <span
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-full"
          style={list.icon ? { background: "var(--color-muted)" } : { background: color, color: "#ffffff" }}
        >
          {list.icon ? (
            <span aria-hidden="true" className="text-[16px] leading-none">
              {list.icon}
            </span>
          ) : (
            <ListGlyph list={{ ...list, color: null }} size="md" className="text-white" />
          )}
        </span>

        <span className={cn("min-w-0 flex-1 truncate text-[16px]", active && "font-semibold text-[var(--app-tint)]")}>
          {list.name}
          {list.members.length > 1 && <span className="sr-only">{t("sidebar.sharedSuffix", locale)}</span>}
        </span>

        {list.members.length > 1 && <UsersIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground/70" />}
        {unread && <span aria-label="New activity" className="size-2 shrink-0 rounded-full bg-[var(--app-tint)]" />}
        {count > 0 && <span className="text-[15px] text-muted-foreground tabular-nums">{count}</span>}
        <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/45" />
      </button>

      <MenuTrigger
        controller={menu}
        payload={list}
        aria-label={`Options for ${list.name}`}
        className="mr-1.5 inline-flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground/70 active:bg-muted"
      >
        <MoreHorizontalIcon className="size-4" />
      </MenuTrigger>
    </div>
  );
}
