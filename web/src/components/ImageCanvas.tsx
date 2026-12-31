import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { LayoutGridIcon, MaximizeIcon, Redo2Icon, Undo2Icon } from "lucide-react";
import { t, useLocale } from "@/lib/i18n";
import { boxOf, fitCamera, revealCamera, type Camera, type Point } from "@/lib/image-board";
import { imageThumbnailUrl } from "@/lib/images";
import { useBoardEditing } from "@/lib/use-board-editing";
import type { BoardStage } from "@/lib/use-board-camera";
import { useBoardPointers } from "@/lib/use-board-pointers";
import { cn } from "@/lib/utils";
import type { SavedImage } from "../../../shared/images.ts";

type TileProps = { image: SavedImage; dx: number; dy: number; selected: boolean; dimmed: boolean; onOpen: (id: number) => void; onFocus: (id: number) => void };

/** Puts what's being dragged above everything, in the order it had. */
const LIFTED = 1_000_000_000;

const Tile = memo(function Tile({ image, dx, dy, selected, dimmed, onOpen, onFocus }: TileProps) {
  const locale = useLocale();
  const { x, y, width, height } = boxOf(image);
  const lifted = dx !== 0 || dy !== 0;
  return (
    <button
      type="button" data-image-id={image.id} aria-label={image.caption ?? t("images.untitled", locale)} aria-pressed={selected}
      // Pointers are the board's; this is the Enter key.
      onClick={(event) => { if (event.detail === 0) onOpen(image.id); }}
      onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) onFocus(image.id); }}
      className={cn(
        "group absolute top-0 left-0 cursor-default outline-none select-none [-webkit-touch-callout:none]",
        lifted ? "cursor-grabbing" : "transition-[translate,opacity] duration-300 motion-reduce:transition-none",
        dimmed && "opacity-15",
      )}
      style={{ width, height, translate: `${x + dx}px ${y + dy}px`, zIndex: image.board.z + (lifted ? LIFTED : 0) }}
    >
      <span
        data-flight
        className={cn(
          "block size-full overflow-hidden rounded-xl bg-muted shadow-[0_0_0_calc(1px/var(--zoom))_var(--app-separator)] outline-[length:0px] outline-[var(--app-tint)] outline-solid",
          "group-focus-visible:outline-[length:calc(2.5px/var(--zoom))]", selected && "outline-[length:calc(2.5px/var(--zoom))]", lifted && "shadow-2xl",
        )}
      >
        <img src={imageThumbnailUrl(image)} alt="" draggable={false} loading="lazy" decoding="async" className="pointer-events-none size-full object-cover" />
      </span>
    </button>
  );
});

const dockButton =
  "inline-flex size-10 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30 [&_svg]:size-[18px]";

type DockProps = { zoom: number; canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void; onTidy: () => void; onFit: () => void };

function Dock({ zoom, canUndo, canRedo, onUndo, onRedo, onTidy, onFit }: DockProps) {
  const locale = useLocale();
  const button = (label: string, icon: ReactNode, onClick: () => void, disabled = false) => (
    <button type="button" className={dockButton} aria-label={label} title={label} onClick={onClick} disabled={disabled}>{icon}</button>
  );
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center max-md:bottom-[calc(6rem+env(safe-area-inset-bottom))]">
      <div role="toolbar" aria-label="Canvas" className="pointer-events-auto flex items-center gap-0.5 rounded-full border bg-[var(--app-surface-elevated)] p-1 shadow-lg">
        {button(t("common.undo", locale), <Undo2Icon />, onUndo, !canUndo)}
        {button(t("canvas.redo", locale), <Redo2Icon />, onRedo, !canRedo)}
        <span aria-hidden="true" className="mx-1 h-5 w-px bg-border" />
        <button type="button" className={cn(dockButton, "w-auto gap-1.5 px-3 text-sm font-medium")} onClick={onTidy}>
          <LayoutGridIcon />{t("canvas.tidy", locale)}
        </button>
        {button(t("canvas.fit", locale), <MaximizeIcon />, onFit)}
        <span className="hidden min-w-11 pr-2 text-center text-xs text-muted-foreground tabular-nums md:inline">{Math.round(zoom * 100)}%</span>
      </div>
    </div>
  );
}

/** From where the stage starts to the bottom of the page, under the phone's dock too. */
function useStage(stage: RefObject<HTMLDivElement | null>): BoardStage & { style: CSSProperties } {
  const [size, setSize] = useState({ height: 420, under: 0, ready: false });
  // Before the first paint, so the board opens for the size it will have.
  useLayoutEffect(() => {
    const page = stage.current?.closest("main");
    if (!page) return;
    const measure = () => {
      if (!stage.current) return;
      const top = stage.current.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop;
      setSize({ height: Math.max(420, page.clientHeight - top), under: parseFloat(getComputedStyle(page).paddingBottom), ready: true });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(page);
    if (stage.current?.previousElementSibling) observer.observe(stage.current.previousElementSibling);
    return () => observer.disconnect();
  }, [stage]);
  const room = useCallback(() => {
    const [box, bar] = [stage.current, stage.current?.querySelector("[role=toolbar]")].map((element) => element?.getBoundingClientRect());
    return { width: box?.width ?? 0, height: box && bar ? bar.top - box.top : 0 };
  }, [stage]);
  return { ref: stage, ready: size.ready, room, style: { height: size.height, marginBottom: -size.under } };
}

/** Dots that stay about as far apart at any zoom. */
function dots({ x, y, zoom }: Camera): CSSProperties {
  let gap = 26 * zoom;
  while (gap < 16) gap *= 2;
  return { backgroundSize: `${gap}px ${gap}px`, backgroundPosition: `${x}px ${y}px` };
}

function worldStyle({ x, y, zoom }: Camera): CSSProperties {
  const style: CSSProperties & { "--zoom": number } = { transform: `translate(${x}px, ${y}px) scale(${zoom})`, "--zoom": zoom };
  return style;
}

type Selection = ReadonlySet<number>;
const NOTHING: Selection = new Set();
const ARROWS: Record<string, Point | undefined> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };

type CanvasProps = {
  projectId: number | null;
  /** All the board's images. */
  images: SavedImage[];
  /** The ones the search found; the others fade. */
  matches: ReadonlySet<number> | null;
  onOpen: (id: number) => void;
};

/** A board where a project's images stay where people put them. */
export function ImageCanvas({ projectId, images, matches, onOpen }: CanvasProps) {
  const locale = useLocale();
  const element = useRef<HTMLDivElement>(null);
  const { style, ...stage } = useStage(element);
  const board = useBoard({ stage, projectId, images, onOpen });
  const { camera, selected, drag, marquee } = board;
  return (
    <div
      ref={element} role="group" aria-label={t("canvas.label", locale)} tabIndex={-1} onKeyDown={board.onKeyDown} onKeyUp={board.onKeyUp} onBlur={board.onBlur}
      className="relative touch-none overflow-hidden border-t bg-[radial-gradient(circle,var(--app-separator)_1.2px,transparent_1.5px)] outline-none" style={{ ...style, ...dots(camera) }}
      // The browser scrolls to what has the focus; here the camera does.
      onScroll={(event) => { event.currentTarget.scrollTo(0, 0); }}
    >
      <div className={cn("absolute inset-0", board.grabbing && "cursor-grab")} {...board.pointers(board.grabbing)} onPointerDownCapture={() => element.current?.focus({ preventScroll: true })}>
        <div
          className={cn("absolute top-0 left-0 origin-top-left", board.gliding && "transition-transform duration-[450ms] ease-out motion-reduce:transition-none")}
          style={worldStyle(camera)}
        >
          {images.map((image) => {
            const by = drag?.ids.has(image.id) ? drag.by : null;
            return (
              <Tile
                key={image.id} image={image} dx={by?.x ?? 0} dy={by?.y ?? 0} selected={selected.has(image.id)}
                dimmed={matches !== null && !matches.has(image.id)} onOpen={onOpen} onFocus={board.reveal}
              />
            );
          })}
        </div>
        {marquee && <div aria-hidden="true" className="absolute rounded-xs border border-[var(--app-tint)] bg-[var(--app-accent-soft)]" style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }} />}
      </div>
      <Dock zoom={camera.zoom} {...board.dock} />
    </div>
  );
}

type BoardInput = Omit<CanvasProps, "matches"> & { stage: BoardStage };

function useBoard({ stage, projectId, images, onOpen }: BoardInput) {
  const editing = useBoardEditing(projectId, images);
  const [chosen, setSelected] = useState(NOTHING);
  // Some may be gone.
  const selected: Selection = new Set(images.map((image) => image.id).filter((id) => chosen.has(id)));
  const { drag, marquee, view, handlers } = useBoardPointers({ stage, projectId, images, onOpen, selected, setSelected, onDrop: editing.moveBy });
  const { move } = view;
  const { room } = stage;
  const fit = (among: readonly SavedImage[]) => { move(() => fitCamera(among.map(boxOf), room()), true); };
  const latest = useRef(images);
  useEffect(() => { latest.current = images; });
  const reveal = useCallback((id: number) => {
    const image = latest.current.find((other) => other.id === id);
    if (image) move((camera) => revealCamera(camera, boxOf(image), room()), true);
    setSelected(new Set([id]));
  }, [move, room]);
  const [grabbing, setGrabbing] = useState(false);

  async function tidy() {
    const some = selected.size > 1 ? selected : null;
    if ((await editing.tidy(some)) && !some) requestAnimationFrame(() => fit(latest.current));
  }

  function shortcut(event: KeyboardEvent): boolean {
    switch (event.key.toLowerCase()) {
      case "z": (event.shiftKey ? editing.redo : editing.undo)(); return true;
      case "a": setSelected(new Set(images.map((image) => image.id))); return true;
      case "0": fit(images); return true;
      default: return false;
    }
  }

  function plainKey({ key, shiftKey, target }: KeyboardEvent): boolean {
    const arrow = ARROWS[key];
    if (arrow && selected.size > 0) editing.moveBy(selected, { x: arrow.x * (shiftKey ? 50 : 10), y: arrow.y * (shiftKey ? 50 : 10) });
    else if (key === "Escape" && selected.size > 0) setSelected(NOTHING);
    // On a button of the bar, the space bar presses it.
    else if (key === " " && !(target instanceof Element && target.closest("[role=toolbar]"))) setGrabbing(true);
    else return false;
    return true;
  }

  return {
    selected, drag, marquee, reveal, camera: view.camera, gliding: view.gliding, grabbing,
    pointers: handlers,
    onKeyDown: (event: KeyboardEvent) => {
      const done = event.metaKey || event.ctrlKey ? shortcut(event) : plainKey(event);
      if (done) event.preventDefault();
    },
    onKeyUp: (event: KeyboardEvent) => { if (event.key === " ") setGrabbing(false); },
    // Letting go of the space bar elsewhere isn't heard here.
    onBlur: (event: FocusEvent) => { if (!event.currentTarget.contains(event.relatedTarget)) setGrabbing(false); },
    dock: { canUndo: editing.canUndo, canRedo: editing.canRedo, onUndo: editing.undo, onRedo: editing.redo, onTidy: () => void tidy(), onFit: () => fit(images) },
  };
}
