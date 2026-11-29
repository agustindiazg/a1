import { useState } from "react";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerDescription, DrawerHandle, DrawerTitle } from "@ui-sdk/react/drawer";
import { ChevronRightIcon, LogOutIcon, PlusIcon, SettingsIcon, UserRoundIcon, XIcon } from "lucide-react";
import { NameDialog } from "@/components/NameDialog";
import { buttonVariants } from "@/components/ui/button";
import { UserAvatar } from "@/components/ui/user-avatar";
import { t, tf, useLocale } from "@/lib/i18n";
import { actions, displayName, useStore } from "@/lib/store";

/**
 * Shared mobile top-right iOS 26 actions: Liquid Glass `+ / ⚙` capsule + circular User Avatar button
 * with a native Account bottom drawer (Profile, Settings, Save guest account, Sign out).
 */
export function MobileTopActions({ showNewList = true }: { showNewList?: boolean }) {
  const { user } = useStore();
  const locale = useLocale();
  const [creatingList, setCreatingList] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [guestSignOutOpen, setGuestSignOutOpen] = useState(false);

  return (
    <>
      <div className="flex items-center gap-2">
        {showNewList ? (
          <div className="ios-glass-cluster liquid-glass">
            <button
              type="button"
              className="ios-glass-icon-btn"
              aria-label={t("nav.newList", locale)}
              onClick={() => setCreatingList(true)}
            >
              <PlusIcon aria-hidden="true" />
            </button>
            <button
              type="button"
              className="ios-glass-icon-btn"
              aria-label={t("account.settings", locale)}
              onClick={() => actions.openSettings()}
            >
              <SettingsIcon aria-hidden="true" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="ios-glass-circle-btn liquid-glass !size-[40px]"
            aria-label={t("account.settings", locale)}
            onClick={() => actions.openSettings()}
          >
            <SettingsIcon aria-hidden="true" />
          </button>
        )}

        {user && (
          <button
            type="button"
            onClick={() => setAccountOpen(true)}
            aria-label={displayName(user)}
            className="liquid-glass relative inline-flex size-[40px] shrink-0 items-center justify-center rounded-full p-0.5 transition-transform active:scale-92"
          >
            <UserAvatar user={user} size="md" className="size-[34px]" />
            {user.guest && (
              <span
                aria-hidden="true"
                className="absolute right-0.5 bottom-0.5 size-2.5 rounded-full bg-warning ring-2 ring-[var(--app-canvas)]"
              />
            )}
          </button>
        )}
      </div>

      {showNewList && (
        <NameDialog
          open={creatingList}
          onOpenChange={setCreatingList}
          title={t("nav.newList", locale)}
          submitLabel={t("nav.createList", locale)}
          onSubmit={async (name) => {
            await actions.createList(name);
          }}
        />
      )}

      {user && (
        <>
          <Drawer side="bottom" open={accountOpen} onOpenChange={setAccountOpen}>
            <DrawerBackdrop className="bg-black/35" />
            <DrawerContent className="ios-sheet ios-modal-sheet">
              <div className="flex flex-col items-center pt-2.5 pb-1.5">
                <DrawerHandle aria-label={t("settings.account", locale)} />
              </div>
              <div className="flex items-center justify-between gap-3 px-5 pt-1 pb-3">
                <div className="flex min-w-0 items-center gap-3">
                  <UserAvatar user={user} size="lg" className="size-12 text-base" />
                  <div className="flex min-w-0 flex-col">
                    <DrawerTitle className="truncate text-[18px] leading-snug font-bold tracking-[-0.02em]">
                      {displayName(user)}
                    </DrawerTitle>
                    <DrawerDescription className="truncate text-[13px] text-muted-foreground">
                      {user.guest ? t("guest.label", locale) : `@${user.username}`}
                    </DrawerDescription>
                  </div>
                </div>
                <DrawerClose className="ios-sheet-close" aria-label={t("lists.done", locale)}>
                  <XIcon aria-hidden="true" />
                </DrawerClose>
              </div>
              <div className="flex flex-col gap-4 px-5 pt-1 pb-6">
                <div className="ios-grouped-card">
                  {user.guest && (
                    <button
                      type="button"
                      onClick={() => {
                        setAccountOpen(false);
                        actions.openSettings("account");
                      }}
                      className="ios-grouped-row flex min-h-[50px] w-full items-center justify-between gap-3 px-4 py-3 text-left text-[16px] font-medium text-[var(--app-tint)] active:bg-muted/50"
                    >
                      <span>{t("guest.saveAccount", locale)}</span>
                      <ChevronRightIcon aria-hidden="true" className="size-4 opacity-50" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setAccountOpen(false);
                      actions.openSettings("profile");
                    }}
                    className="ios-grouped-row flex min-h-[50px] w-full items-center gap-3 px-4 py-3 text-left active:bg-muted/50"
                  >
                    <UserRoundIcon aria-hidden="true" className="size-4.5 text-muted-foreground" />
                    <span className="flex-1 text-[16px]">{t("settings.profile", locale)}</span>
                    <ChevronRightIcon aria-hidden="true" className="size-4 text-muted-foreground/45" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountOpen(false);
                      actions.openSettings();
                    }}
                    className="ios-grouped-row flex min-h-[50px] w-full items-center gap-3 px-4 py-3 text-left active:bg-muted/50"
                  >
                    <SettingsIcon aria-hidden="true" className="size-4.5 text-muted-foreground" />
                    <span className="flex-1 text-[16px]">{t("account.settings", locale)}</span>
                    <ChevronRightIcon aria-hidden="true" className="size-4 text-muted-foreground/45" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAccountOpen(false);
                      if (user.guest) setGuestSignOutOpen(true);
                      else void actions.signOut();
                    }}
                    className="ios-grouped-row flex min-h-[50px] w-full items-center gap-3 px-4 py-3 text-left text-destructive active:bg-muted/50"
                  >
                    <LogOutIcon aria-hidden="true" className="size-4.5" />
                    <span className="flex-1 text-[16px]">{t("account.signOut", locale)}</span>
                  </button>
                </div>
              </div>
            </DrawerContent>
          </Drawer>

          <Drawer side="bottom" open={guestSignOutOpen} onOpenChange={setGuestSignOutOpen}>
            <DrawerBackdrop className="bg-black/35" />
            <DrawerContent className="ios-sheet ios-modal-sheet">
              <div className="flex flex-col items-center pt-2.5 pb-1.5">
                <DrawerHandle aria-label={t("common.cancel", locale)} />
              </div>
              <div className="flex flex-col gap-4 px-5 pt-2 pb-6">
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
                      actions.openSettings("account");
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
        </>
      )}
    </>
  );
}
