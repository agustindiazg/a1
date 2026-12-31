import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { MinusIcon, PlusIcon, SearchIcon } from "lucide-react";
import { ImageCanvas } from "@/components/ImageCanvas";
import { t, useLocale } from "@/lib/i18n";
import { imageThumbnailUrl } from "@/lib/images";
import { muralLayout } from "@/lib/project-mural";
import { storageGet, storageSet } from "@/lib/storage";
import { cn } from "@/lib/utils";
import { boardSize, type SavedImage } from "../../../shared/images.ts";

type Mode = "grid" | "canvas";
type OnOpen = (id: number, among: SavedImage[]) => void;

/** How wide a column aims to be. */
const COLUMN_WIDTHS = [110, 150, 210, 300, 420];
const DEFAULT_SIZE = 2;
const SIZE_KEY = "imagesSize";
const SEEN_KEY = "canvasSeen";
const modeKey = (projectId: number | null) => `imagesView:${projectId ?? "private"}`;

function savedSize(): number {
  const saved = Number(storageGet(SIZE_KEY) ?? DEFAULT_SIZE);
  return Number.isInteger(saved) && COLUMN_WIDTHS[saved] ? saved : DEFAULT_SIZE;
}

/** Columns of pictures at their own shape, each in the shortest one: the order goes on from left to right. */
function ImageColumns({ images, size, onOpen }: { images: SavedImage[]; size: number; onOpen: OnOpen }) {
  const locale = useLocale();
  const list = useRef<HTMLUListElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!list.current) return;
    setWidth(list.current.clientWidth);
    const observer = new ResizeObserver(([entry]) => { if (entry) setWidth(entry.contentRect.width); });
    observer.observe(list.current);
    return () => observer.disconnect();
  }, []);
  const gap = width < 600 ? 8 : 12;
  const fewest = size === COLUMN_WIDTHS.length - 1 ? 1 : 2;
  const columns = Math.max(fewest, Math.floor((width + gap) / ((COLUMN_WIDTHS[size] ?? 210) + gap)));
  const column = (width - gap * (columns - 1)) / columns;
  const boxes = images.map((image) => {
    const shape = boardSize(image);
    return { image, span: 1, height: column * (shape.height / shape.width) };
  });
  const { placed, height } = muralLayout(width > 0 ? boxes : [], columns, gap);
  return (
    <ul ref={list} className="relative" style={{ height }}>
      {placed.map((box) => (
        <li key={box.image.id} className="absolute" style={{ left: box.column * (column + gap), top: box.top, width: column, height: box.height }}>
          <button
            type="button" data-image-id={box.image.id} onClick={() => onOpen(box.image.id, images)}
            aria-label={box.image.caption ?? t("images.untitled", locale)} title={box.image.caption ?? undefined}
            className="group block size-full outline-none"
          >
            <span data-flight className="block size-full overflow-hidden rounded-xl bg-muted ring-1 ring-[var(--app-separator)] group-focus-visible:ring-2 group-focus-visible:ring-[var(--app-tint)] group-active:opacity-80 md:group-hover:opacity-90">
              <img src={imageThumbnailUrl(box.image)} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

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

const pill = "flex h-10 shrink-0 items-center rounded-full bg-[var(--app-surface)] p-0.5 md:h-9 md:bg-muted/70";
const segment = "h-full cursor-pointer rounded-full border-0 bg-transparent px-3 text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:font-medium aria-pressed:text-foreground";
const pressed = "aria-pressed:bg-[var(--app-row-selected)] md:aria-pressed:bg-[var(--app-surface-elevated)] md:aria-pressed:shadow-sm";

function ModeSwitch({ mode, isNew, onChange }: { mode: Mode; isNew: boolean; onChange: (mode: Mode) => void }) {
  const locale = useLocale();
  return (
    <div role="group" aria-label={t("canvas.view", locale)} className={pill}>
      <button type="button" aria-pressed={mode === "grid"} onClick={() => onChange("grid")} className={cn(segment, pressed)}>{t("canvas.grid", locale)}</button>
      <button type="button" aria-pressed={mode === "canvas"} onClick={() => onChange("canvas")} className={cn(segment, pressed, "flex items-center gap-1.5")}>
        {t("canvas.name", locale)}
        {isNew && <span className="rounded-full bg-[var(--app-accent-soft)] px-1.5 py-0.5 text-[11px] leading-none font-semibold text-[var(--app-accent-foreground)]">{t("canvas.new", locale)}</span>}
      </button>
    </div>
  );
}

function SizeButtons({ size, onChange }: { size: number; onChange: (size: number) => void }) {
  const locale = useLocale();
  const step = (label: string, icon: ReactNode, to: number) => (
    <button
      type="button" aria-label={label} title={label} disabled={!COLUMN_WIDTHS[to]} onClick={() => onChange(to)}
      className={cn(segment, "flex w-9 items-center justify-center px-0 hover:text-foreground disabled:pointer-events-none disabled:opacity-35 [&_svg]:size-4")}
    >
      {icon}
    </button>
  );
  return (
    <div className={cn(pill, "max-md:hidden")}>
      {step(t("canvas.smaller", locale), <MinusIcon aria-hidden="true" />, size - 1)}
      {step(t("canvas.larger", locale), <PlusIcon aria-hidden="true" />, size + 1)}
    </div>
  );
}

function SearchField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const locale = useLocale();
  return (
    <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-full bg-[var(--app-surface)] px-3 text-muted-foreground md:h-9 md:max-w-xs md:bg-muted/70">
      <SearchIcon aria-hidden="true" className="size-4 shrink-0" />
      <input
        type="search" value={value} onChange={(event) => onChange(event.target.value)}
        placeholder={t("images.search", locale)} aria-label={t("images.search", locale)}
        className="h-full min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground md:text-sm"
      />
    </label>
  );
}

const matchesQuery = (image: SavedImage, needle: string) => `${image.caption ?? ""} ${image.sourceUrl ?? ""}`.toLocaleLowerCase().includes(needle);

type BrowserProps = {
  images: SavedImage[];
  /** The place they're all in, which has a Canvas; undefined when they're from several. */
  place?: number | null;
  onOpen: OnOpen;
  /** Goes beside the search. */
  filter?: ReactNode;
};

/** Pictures to look through: a grid or, for one place, its Canvas. Each place opens in the view it was left in. */
export function ImagesBrowser({ images, place, onOpen, filter }: BrowserProps) {
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [size, setSize] = useState(savedSize);
  const [seen, setSeen] = useState(() => storageGet(SEEN_KEY) !== null);
  const [chosen, setChosen] = useState<Mode>(() => (place !== undefined && storageGet(modeKey(place)) === "canvas" ? "canvas" : "grid"));
  const mode = place === undefined ? "grid" : chosen;
  const { root, depart } = useFlight(mode);
  const needle = query.trim().toLocaleLowerCase();
  const found = needle ? images.filter((image) => matchesQuery(image, needle)) : images;

  function changeMode(next: Mode) {
    if (place === undefined || next === mode) return;
    depart();
    setChosen(next);
    storageSet(modeKey(place), next);
    if (next === "canvas") {
      setSeen(true);
      storageSet(SEEN_KEY, "1");
    }
  }

  return (
    <div ref={root} className="flex flex-col">
      <div className="mx-auto flex w-full max-w-[960px] flex-wrap items-center gap-2 px-4 pb-4 md:px-8">
        <SearchField value={query} onChange={setQuery} />
        {filter}
        <div className="ml-auto flex items-center gap-2">
          {mode === "grid" && <SizeButtons size={size} onChange={(next) => { setSize(next); storageSet(SIZE_KEY, String(next)); }} />}
          {place !== undefined && <ModeSwitch mode={mode} isNew={!seen} onChange={changeMode} />}
        </div>
      </div>
      {found.length === 0 && <p role="status" className="mx-auto w-full max-w-[960px] px-5 pb-4 text-sm text-muted-foreground md:px-9">{t("images.noResults", locale)}</p>}
      {mode === "canvas" && place !== undefined ? (
        <ImageCanvas projectId={place} images={images} matches={needle ? new Set(found.map((image) => image.id)) : null} onOpen={(id) => onOpen(id, found.some((image) => image.id === id) ? found : images)} />
      ) : (
        <div className="px-4 pb-6 md:px-8"><ImageColumns images={found} size={size} onOpen={onOpen} /></div>
      )}
    </div>
  );
}
