import { useState, type ReactNode } from "react";
import { MinusIcon, PlusIcon, SearchIcon } from "lucide-react";
import { COLUMN_WIDTHS, ImageColumns, savedSize, saveSize, type OnOpenImage } from "@/components/ImageColumns";
import { t, useLocale } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { SavedImage } from "../../../shared/images.ts";

const segment = "h-full cursor-pointer rounded-full border-0 bg-transparent text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring";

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
    <div className="flex h-9 shrink-0 items-center rounded-full bg-muted/70 p-0.5 max-md:hidden">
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
  onOpen: OnOpenImage;
  /** Goes beside the search. */
  filter?: ReactNode;
  /** Goes at the end of the bar; on a phone it floats over the pictures. */
  action?: ReactNode;
};

/** Pictures to look through, in columns. */
export function ImagesBrowser({ images, onOpen, filter, action }: BrowserProps) {
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [size, setSize] = useState(savedSize);
  const needle = query.trim().toLocaleLowerCase();
  const found = needle ? images.filter((image) => matchesQuery(image, needle)) : images;
  return (
    <div className="flex flex-col">
      <div className="mx-auto flex w-full max-w-[960px] flex-wrap items-center gap-2 px-4 pb-4 md:px-8">
        <SearchField value={query} onChange={setQuery} />
        {filter}
        <div className="ml-auto flex items-center gap-2">
          <SizeButtons size={size} onChange={(next) => { setSize(next); saveSize(next); }} />
          {action}
        </div>
      </div>
      {found.length === 0 && <p role="status" className="mx-auto w-full max-w-[960px] px-5 pb-4 text-sm text-muted-foreground md:px-9">{t("images.noResults", locale)}</p>}
      <div className={cn("px-4 pb-6 md:px-8", action && "max-md:pb-16")}><ImageColumns images={found} size={size} onOpen={onOpen} /></div>
    </div>
  );
}
