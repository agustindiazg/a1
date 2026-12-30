import { useMemo, useState } from "react";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerDescription, DrawerHandle, DrawerTitle } from "@ui-sdk/react/drawer";
import { ChevronRightIcon, LogOutIcon, RefreshCwIcon, SettingsIcon, UserRoundIcon } from "lucide-react";
import { ConnectionBadge } from "@/components/Sidebar";
import { buttonVariants } from "@/components/ui/button";
import { UserAvatar } from "@/components/ui/user-avatar";
import { t, tf, useLocale } from "@/lib/i18n";
import { applyPwaUpdate, usePwaUpdate } from "@/lib/pwa-update";
import { actions, displayName, prefsOf, useStore } from "@/lib/store";

/**
 * Full-page mobile Profile view (4th tab in the bottom Liquid Glass dock).
 * Houses user identity, quick counts, Settings entry point, PWA update shortcut, and Sign out.
 */
export function ProfileView() {
  const { user, projects, tasks, prefs, status, pendingOps } = useStore();
  const locale = useLocale();
  const update = usePwaUpdate();
  const [guestSignOutOpen, setGuestSignOutOpen] = useState(false);

  const stats = useMemo(() => {
    let activeProjects = 0;
    for (const l of projects.values()) {
      if (!prefsOf(l.id).archived) activeProjects++;
    }
    let open = 0;
    let done = 0;
    for (const task of tasks.values()) {
      if (task.done) done++;
      else open++;
    }
    return { activeProjects, open, done };
  }, [projects, tasks, prefs]);

  if (!user) return null;

  return (
    <div className="task-view mx-auto flex w-full max-w-[760px] flex-col gap-4 px-4 pt-0 pb-6 md:gap-6 md:px-8 md:py-8">
      {/* Fixed mobile top bar: connection badge only when syncing/offline */}
      <div className="ios-mobile-topbar flex items-center justify-between gap-2 md:hidden">
        <div className="flex items-center">
          {(status !== "live" || pendingOps > 0) && (
            <ConnectionBadge status={status} pendingOps={pendingOps} className="ml-0" />
          )}
        </div>
      </div>

      <header className="flex items-center justify-between gap-2">
        <h1
          tabIndex={-1}
          data-list-heading
          className="text-2xl leading-tight font-semibold tracking-[-0.03em] outline-none md:text-2xl md:font-semibold md:tracking-[-0.025em]"
        >
          {t("nav.profile", locale)}
        </h1>
      </header>

      {/* User identity card */}
      <section className="ios-grouped-card">
        <div className="flex items-center gap-3 px-4 py-4">
          <UserAvatar user={user} size="lg" className="size-14 text-lg" />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate text-lg leading-snug font-semibold tracking-[-0.02em]">
              {displayName(user)}
            </span>
            <span className="truncate text-sm text-muted-foreground">
              {user.guest ? t("guest.label", locale) : `@${user.username}`}
            </span>
            {user.email && (
              <span className="truncate text-sm text-muted-foreground/80">{user.email}</span>
            )}
          </div>
        </div>

        {user.guest && (
          <button
            type="button"
            onClick={() => actions.openSettings("account")}
            className="ios-grouped-row flex min-h-[50px] w-full items-center justify-between gap-3 px-4 py-3 text-left text-base font-semibold text-[var(--app-tint)] active:bg-muted/50"
          >
            <span>{t("guest.saveAccount", locale)}</span>
            <ChevronRightIcon aria-hidden="true" className="size-4 opacity-60" />
          </button>
        )}
      </section>

      {/* Compact activity overview */}
      <section className="grid grid-cols-3 gap-2">
        <button
          type="button"
          onClick={() => actions.selectView("projects")}
          className="ios-smart-tile items-center gap-1 py-3 text-center"
        >
          <span className="text-2xl leading-none font-semibold tracking-tight tabular-nums">{stats.activeProjects}</span>
          <span className="text-xs font-medium text-muted-foreground">{t("profile.statsProjects", locale)}</span>
        </button>
        <button
          type="button"
          onClick={() => actions.selectView("today")}
          className="ios-smart-tile items-center gap-1 py-3 text-center"
        >
          <span className="text-2xl leading-none font-semibold tracking-tight tabular-nums">{stats.open}</span>
          <span className="text-xs font-medium text-muted-foreground">{t("profile.statsOpen", locale)}</span>
        </button>
        <div className="ios-smart-tile items-center gap-1 py-3 text-center">
          <span className="text-2xl leading-none font-semibold tracking-tight tabular-nums">{stats.done}</span>
          <span className="text-xs font-medium text-muted-foreground">{t("profile.statsDone", locale)}</span>
        </div>
      </section>

      {user.superAdmin && <button className="ios-grouped-card p-4 text-left" onClick={() => actions.selectView("admin")}>
        {locale === "es" ? "Administración" : "Administration"}
      </button>}
      {/* Settings tucked cleanly inside Profile */}
      <section className="ios-grouped-card">
        <button
          type="button"
          onClick={() => actions.openSettings()}
          className="ios-grouped-row flex min-h-[58px] w-full items-center gap-3 px-4 py-3 text-left active:bg-muted/50"
        >
          <SettingsIcon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-base font-medium text-foreground">{t("settings.title", locale)}</span>
            <span className="truncate text-xs text-muted-foreground">{t("profile.settingsHint", locale)}</span>
          </div>
          <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/45" />
        </button>

        <button
          type="button"
          onClick={() => actions.openSettings("profile")}
          className="ios-grouped-row flex min-h-[52px] w-full items-center gap-3 px-4 py-3 text-left active:bg-muted/50"
        >
          <UserRoundIcon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
          <span className="flex-1 text-base font-medium text-foreground">{t("settings.profile", locale)}</span>
          <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/45" />
        </button>

        {update.available && (
          <button
            type="button"
            disabled={update.applying}
            onClick={() => void applyPwaUpdate()}
            className="ios-grouped-row flex min-h-[52px] w-full items-center gap-3 px-4 py-3 text-left text-[var(--app-tint)] active:bg-muted/50"
          >
            <RefreshCwIcon aria-hidden="true" className={`size-5 shrink-0 ${update.applying ? "animate-spin" : ""}`} />
            <span className="flex-1 text-base font-semibold">
              {update.applying ? t("update.updating", locale) : t("update.available", locale)}
            </span>
            <span className="text-sm font-semibold">{t("update.action", locale)}</span>
          </button>
        )}
      </section>

      {/* Sign out */}
      <section className="ios-grouped-card">
        <button
          type="button"
          onClick={() => {
            if (user.guest) setGuestSignOutOpen(true);
            else void actions.signOut();
          }}
          className="ios-grouped-row flex min-h-[52px] w-full items-center gap-3 px-4 py-3 text-left text-destructive active:bg-muted/50"
        >
          <LogOutIcon aria-hidden="true" className="size-5 shrink-0" />
          <span className="flex-1 text-base font-medium">{t("account.signOut", locale)}</span>
        </button>
      </section>

      <Drawer side="bottom" open={guestSignOutOpen} onOpenChange={setGuestSignOutOpen}>
        <DrawerBackdrop className="bg-black/35" />
        <DrawerContent className="ios-sheet ios-modal-sheet">
          <div className="flex flex-col items-center pt-2 pb-1">
            <DrawerHandle aria-label={t("common.cancel", locale)} />
          </div>
          <div className="flex flex-col gap-4 px-4 pt-2 pb-6">
            <div className="flex flex-col gap-2 text-center">
              <DrawerTitle className="text-lg font-semibold tracking-tight">{t("guest.signOutTitle", locale)}</DrawerTitle>
              <DrawerDescription className="text-sm leading-relaxed text-muted-foreground">
                {tf("guest.signOutBody", { name: `@${user.username}` }, locale)}
              </DrawerDescription>
            </div>
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setGuestSignOutOpen(false);
                  actions.openSettings("account");
                }}
                className={buttonVariants({ variant: "default", className: "h-12 w-full rounded-xl text-base font-semibold" })}
              >
                {t("guest.saveAccount", locale)}
              </button>
              <button
                type="button"
                onClick={() => {
                  setGuestSignOutOpen(false);
                  void actions.signOut();
                }}
                className={buttonVariants({ variant: "destructive", className: "h-12 w-full rounded-xl text-base font-semibold" })}
              >
                {t("guest.signOutAnyway", locale)}
              </button>
              <DrawerClose className={buttonVariants({ variant: "secondary", className: "h-12 w-full rounded-xl text-base font-medium" })}>
                {t("common.cancel", locale)}
              </DrawerClose>
            </div>
          </div>
        </DrawerContent>
      </Drawer>
    </div>
  );
}
