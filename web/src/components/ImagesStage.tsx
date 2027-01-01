import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuTrigger } from "@ui-sdk/react/menu";
import { Maximize2Icon, PlusIcon, XIcon } from "lucide-react";
import { ImageCanvas } from "@/components/ImageCanvas";
import { ImageColumns, savedSize } from "@/components/ImageColumns";
import { dropHandlers } from "@/components/ImageComposer";
import { useImageViewer } from "@/components/use-image-viewer";
import { t, useLocale } from "@/lib/i18n";
import { imageFileIn } from "@/lib/images";
import { actions, useStore } from "@/lib/store";
import { storageGet, storageSet } from "@/lib/storage";
import { cn } from "@/lib/utils";
import type { SavedImage } from "../../../shared/images.ts";

type Mode = "grid" | "canvas";
const PRIVATE = "private";
const SEEN_KEY = "canvasSeen";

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
const roundButton = cn(floating, "inline-flex size-11 cursor-pointer items-center justify-center rounded-full p-0 text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-5");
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

/** Takes a pasted picture before the page behind does. */
function usePastedPicture(active: boolean, onFile: (file: File) => void) {
  const latest = useRef(onFile);
  useEffect(() => { latest.current = onFile; });
  useEffect(() => {
    if (!active) return;
    const onPaste = (event: ClipboardEvent) => {
      const file = imageFileIn(event.clipboardData?.files);
      if (!file) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      latest.current(file);
    };
    window.addEventListener("paste", onPaste, true);
    return () => window.removeEventListener("paste", onPaste, true);
  }, [active]);
}

type StageProps = { projectId: number | null; name: string; images: SavedImage[]; onClose: () => void };

/** A project's images, or your private ones, over the whole screen: on their Canvas, or as a grid. */
function ImagesStage({ projectId, name, images: all, onClose }: StageProps) {
  const locale = useLocale();
  const bar = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<Mode>("canvas");
  const { root, depart } = useFlight(mode);
  const images = useMemo(() => all.filter((image) => image.projectId === projectId), [all, projectId]);
  const { viewer, onOpen } = useImageViewer(images);
  const [added, setAdded] = useState<number | null>(null);
  const { imageComposer } = useStore();
  const add = (file: File | null = null) => actions.openImageComposer(projectId, file, (image) => setAdded(image.id));
  usePastedPicture(imageComposer === null && !viewer, add);

  function changeMode(next: Mode) {
    if (next === mode) return;
    depart();
    setAdded(null);
    setMode(next);
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogBackdrop className="bg-[var(--app-canvas)]" />
      <DialogContent className="m-0 h-dvh max-h-none w-screen max-w-none gap-0 overflow-hidden rounded-none border-0 bg-[var(--app-canvas)] p-0 text-foreground shadow-none md:bg-background">
        <DialogTitle className="sr-only">{t("nav.images", locale)}: {name}</DialogTitle>
        <div ref={bar} className="pointer-events-none absolute inset-x-0 top-0 z-20 grid grid-cols-[1fr_auto_1fr] items-center px-3 pt-[max(0.75rem,env(safe-area-inset-top))] md:px-4">
          <DialogClose className={roundButton} aria-label={t("common.close", locale)} title={t("common.close", locale)}>
            <XIcon aria-hidden="true" />
          </DialogClose>
          <ModeSwitch mode={mode} onChange={changeMode} />
          <button type="button" className={cn(roundButton, "justify-self-end")} onClick={() => add()} aria-label={t("images.new", locale)} title={t("images.new", locale)}>
            <PlusIcon aria-hidden="true" />
          </button>
        </div>
        <div ref={root} className="absolute inset-0" {...dropHandlers(add)}>
          {mode === "canvas" ? (
            <ImageCanvas projectId={projectId} images={images} bar={bar} added={added} onOpen={(id) => onOpen(id, images)} />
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

const canvasButton = cn(
  "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full text-sm font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4",
  "max-md:fixed max-md:bottom-[calc(72px+max(12px,env(safe-area-inset-bottom)-13px))] max-md:left-1/2 max-md:z-30 max-md:h-11 max-md:-translate-x-1/2 max-md:border max-md:bg-[var(--app-surface-elevated)] max-md:px-4.5 max-md:shadow-lg",
  "md:h-9 md:border-0 md:bg-muted/70 md:px-3.5",
);

/** A project, or your private images. */
type CanvasPlace = { id: number | null; name: string };
type CanvasButtonProps = {
  /** The ones with images: with several, it asks which one to open. */
  places: readonly CanvasPlace[];
  images: SavedImage[];
};

/** The button that opens a Canvas over the whole screen. On a phone it floats above the dock. */
export function CanvasButton({ places, images }: CanvasButtonProps) {
  const locale = useLocale();
  const [opened, setOpened] = useState<{ id: number | null } | null>(null);
  const [seen, setSeen] = useState(() => storageGet(SEEN_KEY) !== null);
  const open = opened && places.find((place) => place.id === opened.id);
  const only = places.length === 1 ? places[0] : undefined;

  function show(id: number | null) {
    setOpened({ id });
    setSeen(true);
    storageSet(SEEN_KEY, "1");
  }

  const label = (
    <>
      <Maximize2Icon aria-hidden="true" />
      {t("canvas.name", locale)}
      {!seen && <span className="rounded-full bg-[var(--app-accent-soft)] px-1.5 py-0.5 text-[11px] leading-none font-semibold text-[var(--app-accent-foreground)]">{t("canvas.new", locale)}</span>}
    </>
  );
  return (
    <>
      {only ? (
        <button type="button" onClick={() => show(only.id)} aria-haspopup="dialog" className={canvasButton}>{label}</button>
      ) : (
        <Menu presentation="auto" onAction={(value) => show(value === PRIVATE ? null : Number(value))}>
          <MenuTrigger className={canvasButton}>{label}</MenuTrigger>
          <MenuContent align="end" collisionPadding={8}>
            <MenuGroup>
              <MenuGroupLabel>{t("canvas.openOf", locale)}</MenuGroupLabel>
              {places.map(({ id, name }) => <MenuItem key={id ?? PRIVATE} value={id === null ? PRIVATE : String(id)}>{name}</MenuItem>)}
            </MenuGroup>
          </MenuContent>
        </Menu>
      )}
      {open && <ImagesStage projectId={open.id} name={open.name} images={images} onClose={() => setOpened(null)} />}
    </>
  );
}
