import type { ComponentProps, ReactNode } from "react";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerDescription, DrawerHandle, DrawerTitle } from "@ui-sdk/react/drawer";
import { XIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { t, useLocale } from "@/lib/i18n";
import { useIsMobile } from "@/lib/media";
import { cn } from "@/lib/utils";

type ResponsiveSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed?: () => void;
  title: ReactNode;
  description?: ReactNode;
  /** Accessible label for the mobile drag handle (defaults to "Close"). */
  handleLabel?: string;
  /** Label for the top-right dismiss button on mobile (defaults to localized "Done"). */
  closeLabel?: string;
  /** Disable dismiss controls while a destructive/saving request is in flight. */
  dismissible?: boolean;
  initialFocus?: ComponentProps<typeof DialogContent>["initialFocus"];
  finalFocus?: ComponentProps<typeof DialogContent>["finalFocus"];
  /** Extra classes on desktop DialogContent (e.g. max-w-md). */
  dialogClassName?: string;
  /** Extra classes on mobile DrawerContent. */
  drawerClassName?: string;
  /** Optional footer rendered at bottom on desktop (and optionally on mobile when showFooterOnMobile is true). */
  footer?: ReactNode;
  showFooterOnMobile?: boolean;
  children: ReactNode;
};

/**
 * Renders as a centered Dialog on desktop (>= 768px) and as a native bottom Drawer on mobile (< 768px).
 * Ensures the app never shows centered modals on phones.
 */
export function ResponsiveSheet({
  open,
  onOpenChange,
  onClosed,
  title,
  description,
  handleLabel,
  closeLabel,
  dismissible = true,
  initialFocus,
  finalFocus,
  dialogClassName,
  drawerClassName,
  footer,
  showFooterOnMobile = false,
  children,
}: ResponsiveSheetProps) {
  const isMobile = useIsMobile();
  const locale = useLocale();
  const doneLabel = closeLabel ?? t("projects.done", locale);

  if (isMobile) {
    return (
      <Drawer
        side="bottom"
        open={open}
        dismissible={dismissible}
        onOpenChangeComplete={(next) => !next && onClosed?.()}
        onOpenChange={onOpenChange}
      >
        <DrawerBackdrop className="bg-black/35" />
        <DrawerContent
          initialFocus={initialFocus}
          finalFocus={finalFocus}
          className={cn("ios-sheet ios-modal-sheet", drawerClassName)}
        >
          <div className="flex shrink-0 flex-col items-center pt-2.5 pb-1.5">
            <DrawerHandle aria-label={handleLabel ?? doneLabel} />
          </div>
          <div className="flex shrink-0 items-start justify-between gap-3 px-5 pt-1 pb-3">
            <div className="min-w-0 flex-1">
              <DrawerTitle className="text-[20px] leading-snug font-bold tracking-[-0.02em]">{title}</DrawerTitle>
              {description && <DrawerDescription className="mt-1 text-[13px] leading-snug text-muted-foreground">{description}</DrawerDescription>}
            </div>
            {dismissible && (
              <DrawerClose className="ios-sheet-close" aria-label={doneLabel}>
                <XIcon aria-hidden="true" />
              </DrawerClose>
            )}
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-y-contain px-5 pt-1 pb-6">
            {children}
            {showFooterOnMobile && footer}
          </div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog
      open={open}
      dismissible={dismissible}
      onOpenChangeComplete={(next) => !next && onClosed?.()}
      onOpenChange={onOpenChange}
    >
      <DialogBackdrop />
      <DialogContent initialFocus={initialFocus} finalFocus={finalFocus} className={dialogClassName}>
        <div className="flex flex-col gap-1.5">
          <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
          {description && <DialogDescription className="text-sm text-muted-foreground">{description}</DialogDescription>}
        </div>
        {children}
        {footer === undefined ? (
          <div className="flex justify-end">
            <DialogClose className={buttonVariants({ variant: "outline" })}>{doneLabel}</DialogClose>
          </div>
        ) : (
          footer
        )}
      </DialogContent>
    </Dialog>
  );
}
