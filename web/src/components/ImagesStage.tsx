import { useLayoutEffect, useRef, useState } from "react";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { Maximize2Icon, XIcon } from "lucide-react";
import { ImageCanvas } from "@/components/ImageCanvas";
import { ImageColumns, savedSize } from "@/components/ImageColumns";
import { useImageViewer } from "@/components/ImagesView";
import { t, useLocale } from "@/lib/i18n";
import { storageGet, storageSet } from "@/lib/storage";
import { cn } from "@/lib/utils";
import type { SavedImage } from "../../../shared/images.ts";

type Mode = "grid" | "canvas";
const SEEN_KEY = "canvasSeen";
const modeKey = (projectId: number) => `imagesView:${projectId}`;

const FLIGHT = { duration: 520, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };
const tilesIn = (root: HTMLElement | null) => [...(root?.querySelectorAll<HTMLElement>("[data-image-id]") ?? [])];
const onScreen = (box: DOMRect) => box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth;

function fly(root: HTMLElement | null, from: ReadonlyMap<string, DOMRect>) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const tile of tilesIn(root)) {
    const [start, end] = [from.get(tile.dataset["imageId"] ?? ""), tile.getBoundingClientRect()];
    if (!start || end.width === 0 || !(onScreen(start) || onScreen(end))) continue;
    const scale = end.width / tile.offsetWidth; // the Canvas may be zoomed
    const move = `translate(${(start.left - end.left) / scale}px, ${(start.top - end.top) / scale}px) scale(${start.width / end.width})`;
    tile.querySelector("[data-flight]")?.animate([{ transform: move, transformOrigin: "0 0" }, { transform: "none", transformOrigin: "0 0" }], FLIGHT);
  }
}

/** Each picture goes from where it was in one view to where it is in the other. Call `depart` before changing. */
function useFlight(mode: Mode) {
  const root = useRef<HTMLDivElement>(null);
  const from = useRef<Map<string, DOMRect> | null>(null);
  useLayoutEffect(() => {
    // Before the next paint, but once the view knows its size: the grid counts its columns, and the Canvas its zoom.
    const frame = requestAnimationFrame(() => {
      if (from.current) fly(root.current, from.current);
      from.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [mode]);
  const depart = () => { from.current = new Map(tilesIn(root.current).map((tile) => [tile.dataset["imageId"] ?? "", tile.getBoundingClientRect()])); };
  return { root, depart };
}

const floating = "pointer-events-auto border bg-[var(--app-surface-elevated)] shadow-lg";
const segment =
  "h-full cursor-pointer rounded-full border-0 bg-transparent px-4 text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-muted aria-pressed:font-medium aria-pressed:text-foreground";

function ModeSwitch({ mode, onChange }: { mode: Mode; onChange: (mode: Mode) => void }) {
  const locale = useLocale();
  const button = (value: Mode, label: string) => (
    <button type="button" aria-pressed={mode === value} onClick={() => onChange(value)} className={segment}>{label}</button>
  );
  return (
    <div role="group" aria-label={t("canvas.view", locale)} className={cn(floating, "flex h-11 items-center rounded-full p-1")}>
      {button("grid", t("canvas.grid", locale))}
      {button("canvas", t("canvas.name", locale))}
    </div>
  );
}

type StageProps = { projectId: number; name: string; images: SavedImage[]; onClose: () => void };

/** A project's images over the whole screen, as a grid or on their Canvas. Opens in the view it was left in. */
function ImagesStage({ projectId, name, images, onClose }: StageProps) {
  const locale = useLocale();
  const bar = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<Mode>(() => (storageGet(modeKey(projectId)) === "grid" ? "grid" : "canvas"));
  const { root, depart } = useFlight(mode);
  const { viewer, onOpen } = useImageViewer(images);

  function changeMode(next: Mode) {
    if (next === mode) return;
    depart();
    setMode(next);
    storageSet(modeKey(projectId), next);
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogBackdrop className="bg-[var(--app-canvas)]" />
      <DialogContent className="m-0 h-dvh max-h-none w-screen max-w-none gap-0 overflow-hidden rounded-none border-0 bg-[var(--app-canvas)] p-0 text-foreground shadow-none md:bg-background">
        <DialogTitle className="sr-only">{t("nav.images", locale)}: {name}</DialogTitle>
        <div ref={bar} className="pointer-events-none absolute inset-x-0 top-0 z-20 grid grid-cols-[1fr_auto_1fr] items-center px-3 pt-[max(0.75rem,env(safe-area-inset-top))] md:px-4">
          <DialogClose className={cn(floating, "inline-flex size-11 cursor-pointer items-center justify-center rounded-full p-0 text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-5")} aria-label={t("common.close", locale)} title={t("common.close", locale)}>
            <XIcon aria-hidden="true" />
          </DialogClose>
          <ModeSwitch mode={mode} onChange={changeMode} />
        </div>
        <div ref={root} className="absolute inset-0">
          {mode === "canvas" ? (
            <ImageCanvas projectId={projectId} images={images} bar={bar} onOpen={(id) => onOpen(id, images)} />
          ) : (
            <div className="h-full overflow-y-auto overscroll-contain px-3 pt-[calc(4.5rem+env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] md:px-6">
              <ImageColumns images={images} size={savedSize()} onOpen={onOpen} />
            </div>
          )}
        </div>
        {viewer}
      </DialogContent>
    </Dialog>
  );
}

/** The button that opens a project's Canvas over the whole screen. */
export function CanvasButton(props: Omit<StageProps, "onClose">) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(() => storageGet(SEEN_KEY) !== null);

  function show() {
    setOpen(true);
    setSeen(true);
    storageSet(SEEN_KEY, "1");
  }

  return (
    <>
      <button
        type="button" onClick={show} aria-haspopup="dialog"
        className="inline-flex h-10 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-[var(--app-surface)] px-3.5 text-sm font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring md:h-9 md:bg-muted/70 [&_svg]:size-4"
      >
        <Maximize2Icon aria-hidden="true" />
        {t("canvas.name", locale)}
        {!seen && <span className="rounded-full bg-[var(--app-accent-soft)] px-1.5 py-0.5 text-[11px] leading-none font-semibold text-[var(--app-accent-foreground)]">{t("canvas.new", locale)}</span>}
      </button>
      {open && <ImagesStage {...props} onClose={() => setOpen(false)} />}
    </>
  );
}
