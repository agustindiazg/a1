import { useEffect, type ReactNode } from "react";
import { Drawer, DrawerBackdrop, DrawerContent, DrawerHandle, DrawerTitle } from "@ui-sdk/react/drawer";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCanSplitDetail, useIsMobile } from "@/lib/media";
import { useSidebarCollapsed } from "@/lib/sidebar";

type Props = {
  /** Names the `data-note-<kind>` attribute ("split" or "overlay") tests and styles find it by. */
  kind: "links" | "comments";
  title: string;
  closeLabel: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
};

/**
 * A panel beside a note's text (its links, its comments): docked at the right when there's room,
 * over the right edge on a tighter desktop, and a bottom drawer on phones.
 */
export function NoteSidePanel({ kind, title, closeLabel, open, onOpenChange, children }: Props) {
  const isMobile = useIsMobile();
  const canSplit = useCanSplitDetail(useSidebarCollapsed());
  const overlay = open && !isMobile && !canSplit;

  // Escape closes the panel when it floats over the note (unless a dialog or menu is open).
  useEffect(() => {
    if (!overlay) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]'))
        return;
      event.preventDefault();
      onOpenChange(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [overlay, onOpenChange]);

  if (isMobile) {
    return (
      <Drawer side="bottom" open={open} onOpenChange={onOpenChange}>
        <DrawerBackdrop className="bg-black/35" />
        <DrawerContent className="ios-sheet max-h-[80dvh]">
          <div className="flex shrink-0 flex-col items-center pt-2.5 pb-1.5">
            <DrawerHandle aria-label={closeLabel} />
          </div>
          <DrawerTitle className="shrink-0 px-5 pt-1 pb-3 text-[20px] leading-snug font-bold tracking-[-0.02em]">
            {title}
          </DrawerTitle>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-3 pb-6">{children}</div>
        </DrawerContent>
      </Drawer>
    );
  }

  if (!open) return null;

  const body = (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3 pb-2">
        <h2 className="text-[13px] font-semibold">{title}</h2>
        <Button variant="ghost" size="icon-sm" aria-label={closeLabel} onClick={() => onOpenChange(false)}>
          <XIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">{children}</div>
    </>
  );

  if (canSplit) {
    return (
      <aside
        aria-label={title}
        {...{ [`data-note-${kind}`]: "split" }}
        className="sticky top-8 mt-8 mr-6 flex max-h-[calc(100dvh-6rem)] w-[288px] shrink-0 flex-col self-start overflow-hidden rounded-2xl border border-[var(--app-pane-border)] bg-[var(--app-surface)] shadow-[0_1px_3px_rgba(0,0,0,0.03)]"
      >
        {body}
      </aside>
    );
  }

  return (
    <>
      <div aria-hidden="true" onClick={() => onOpenChange(false)} className="fixed inset-0 z-30 bg-black/15" />
      <aside
        aria-label={title}
        {...{ [`data-note-${kind}`]: "overlay" }}
        className="fixed top-2.5 right-2.5 bottom-2.5 z-40 flex w-[min(340px,calc(100vw-28px))] flex-col overflow-hidden rounded-2xl border border-[var(--app-pane-border)] bg-[var(--app-surface)] shadow-2xl"
      >
        {body}
      </aside>
    </>
  );
}
