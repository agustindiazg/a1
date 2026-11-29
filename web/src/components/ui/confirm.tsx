import { useSyncExternalStore } from "react";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerDescription, DrawerHandle, DrawerTitle } from "@ui-sdk/react/drawer";
import { t, useLocale } from "@/lib/i18n";
import { useIsMobile } from "@/lib/media";
import { buttonVariants } from "./button";

type Question = { title: string; description: string; action: string; destructive?: boolean };
type Entry = { question: Question; resolve: (confirmed: boolean) => void };

let current: Entry | null = null;
const queue: Entry[] = [];
const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

function advance() {
  current = queue.shift() ?? null;
  notify();
}

function settle(confirmed: boolean) {
  const entry = current;
  if (!entry) return;
  current = null;
  notify();
  entry.resolve(confirmed);
  queueMicrotask(advance);
}

/** `if (await confirm({...})) ...` from any event handler. Needs <ConfirmDialog /> mounted once. */
export function confirm(question: Question): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const entry: Entry = { question, resolve };
    if (!current) {
      current = entry;
      notify();
    } else {
      queue.push(entry);
    }
  });
}

function useCurrentQuestion(): Question | null {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => current?.question ?? null,
    () => null,
  );
}

export function ConfirmDialog() {
  const payload = useCurrentQuestion();
  const isMobile = useIsMobile();
  const locale = useLocale();
  const open = payload !== null;

  if (isMobile) {
    return (
      <Drawer side="bottom" open={open} onOpenChange={(next) => !next && settle(false)}>
        <DrawerBackdrop className="bg-black/35" />
        <DrawerContent className="ios-sheet ios-modal-sheet">
          <div className="flex flex-col items-center pt-2.5 pb-1.5">
            <DrawerHandle aria-label={t("common.cancel", locale)} />
          </div>
          <div className="flex flex-col gap-4 px-5 pt-2 pb-6">
            <div className="flex flex-col gap-1.5 text-center">
              <DrawerTitle className="text-[18px] font-semibold tracking-tight">{payload?.title}</DrawerTitle>
              <DrawerDescription className="text-[14px] leading-relaxed text-muted-foreground">
                {payload?.description}
              </DrawerDescription>
            </div>
            <div className="flex flex-col gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => settle(true)}
                className={buttonVariants({
                  variant: payload?.destructive ? "destructive" : "default",
                  className: "h-12 w-full rounded-2xl text-[16px] font-semibold",
                })}
              >
                {payload?.action}
              </button>
              <DrawerClose
                className={buttonVariants({
                  variant: "secondary",
                  className: "h-12 w-full rounded-2xl text-[16px] font-medium",
                })}
              >
                {t("common.cancel", locale)}
              </DrawerClose>
            </div>
          </div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next, details) => {
        if (!next) settle(details.returnValue === "confirm");
      }}
    >
      <AlertDialogBackdrop />
      <AlertDialogContent>
        <div className="flex flex-col gap-2">
          <AlertDialogTitle className="text-lg font-semibold">{payload?.title}</AlertDialogTitle>
          <AlertDialogDescription className="text-muted-foreground">{payload?.description}</AlertDialogDescription>
        </div>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <AlertDialogClose className={buttonVariants({ variant: "outline" })}>{t("common.cancel", locale)}</AlertDialogClose>
          <AlertDialogClose
            value="confirm"
            className={buttonVariants({ variant: payload?.destructive ? "destructive" : "default" })}
          >
            {payload?.action}
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
