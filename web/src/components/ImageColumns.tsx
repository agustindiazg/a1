import { useLayoutEffect, useRef, useState } from "react";
import { t, useLocale } from "@/lib/i18n";
import { imageThumbnailUrl } from "@/lib/images";
import { muralLayout } from "@/lib/project-mural";
import { storageGet, storageSet } from "@/lib/storage";
import { boardSize, type SavedImage } from "../../../shared/images.ts";

export type OnOpenImage = (id: number, among: SavedImage[]) => void;

/** How wide a column aims to be, for each size. */
export const COLUMN_WIDTHS = [110, 150, 210, 300, 420];
const DEFAULT_SIZE = 2;
const SIZE_KEY = "imagesSize";

export function savedSize(): number {
  const saved = Number(storageGet(SIZE_KEY) ?? DEFAULT_SIZE);
  return Number.isInteger(saved) && COLUMN_WIDTHS[saved] ? saved : DEFAULT_SIZE;
}

export const saveSize = (size: number) => storageSet(SIZE_KEY, String(size));

/** Columns of pictures at their own shape, each in the shortest one: the order goes on from left to right. */
export function ImageColumns({ images, size, onOpen }: { images: SavedImage[]; size: number; onOpen: OnOpenImage }) {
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
