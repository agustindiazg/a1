// The gradient at the top of a project or a custom view, like in the Apple apps (ProjectCoverViews.swift).
import { useEffect, useRef, type CSSProperties } from "react";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { Radio, RadioGroup } from "@ui-sdk/react/radio";
import { BanIcon } from "lucide-react";
import { t, useLocale } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PROJECT_COVERS, type ProjectCover } from "../../../shared/types.ts";

// Same colors as the Apple apps, top left to bottom right.
const GRADIENTS: Record<ProjectCover, [from: string, to: string]> = {
  sunset: ["#ff9e45", "#f55478"],
  ocean: ["#33c7d9", "#2e63eb"],
  forest: ["#66c26b", "#147366"],
  lavender: ["#c7a8fa", "#8c6bed"],
  peach: ["#ffd1ad", "#fa8c80"],
  mint: ["#9ef0cc", "#40bfc7"],
  dusk: ["#3d3b8f", "#9e4db3"],
  sand: ["#f5e3bd", "#d4ab7a"],
};

/** The gradient with a soft light in the corner, so it doesn't look like a plain block. */
function coverStyle(cover: ProjectCover): CSSProperties {
  const [from, to] = GRADIENTS[cover];
  return { backgroundImage: `radial-gradient(260px circle at top right, rgb(255 255 255 / 0.28), transparent), linear-gradient(to bottom right, ${from}, ${to})` };
}

type PickerProps = { value: ProjectCover | null; onChange: (cover: ProjectCover | null) => void; className?: string; tileClassName?: string };

/** Every cover, and none. */
export function CoverPicker({ value, onChange, className, tileClassName }: PickerProps) {
  const locale = useLocale();
  const tile = cn(
    "h-8 w-full rounded-md border-transparent outline-none ring-offset-2 ring-offset-background focus-visible:ring-2 focus-visible:ring-ring data-checked:ring-2 data-checked:ring-foreground",
    tileClassName,
  );
  return (
    <RadioGroup
      aria-label={t("cover.title", locale)} value={value ?? "none"} className={cn("grid grid-cols-9 gap-1.5", className)}
      onValueChange={(next) => {
        const cover = PROJECT_COVERS.find((c) => c === next) ?? null;
        if (cover !== value) onChange(cover);
      }}
    >
      <Radio value="none" aria-label={t("cover.none", locale)} title={t("cover.none", locale)} className={cn(tile, "border-input bg-background text-muted-foreground")}>
        <BanIcon aria-hidden="true" className="size-4" />
      </Radio>
      {PROJECT_COVERS.map((cover) => (
        <Radio key={cover} value={cover} aria-label={t(`cover.${cover}`, locale)} title={t(`cover.${cover}`, locale)} className={tile} style={coverStyle(cover)} />
      ))}
    </RadioGroup>
  );
}

/** The cover across the top of the page, before its `task-view`. Clicking it changes it. */
export function PageCover({ cover, onChange }: { cover: ProjectCover | null | undefined; onChange: (cover: ProjectCover | null) => void }) {
  const locale = useLocale();
  const ref = useRef<HTMLButtonElement>(null);
  const shown = Boolean(cover);
  // On phones the floating top bar brings its fade back once the page's content reaches it (styles.css).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => el.toggleAttribute("data-passed", !entry?.isIntersecting), { rootMargin: "-64px 0px 0px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [shown]);
  if (!cover) return null;
  return (
    <Popover>
      <PopoverTrigger
        ref={ref}
        aria-label={`${t("cover.title", locale)}: ${t(`cover.${cover}`, locale)}. ${t("cover.change", locale)}`} title={t("cover.change", locale)}
        className="page-cover block w-full cursor-pointer rounded-none border-0 p-0 shadow-none outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset" style={coverStyle(cover)}
      />
      <PopoverContent align="center" collisionPadding={8} className="flex w-72 flex-col gap-3 p-3">
        <PopoverTitle className="text-sm font-medium">{t("cover.title", locale)}</PopoverTitle>
        <CoverPicker value={cover} onChange={onChange} className="grid-cols-3 gap-2" tileClassName="h-12" />
      </PopoverContent>
    </Popover>
  );
}

/** The page's emoji, large and over the cover's edge. */
export function CoverIcon({ icon }: { icon: string }) {
  return (
    <span aria-hidden="true" className="relative -mt-13 flex size-18 items-center justify-center self-start rounded-2xl bg-[var(--app-canvas)] text-5xl leading-none md:bg-[var(--app-surface)]">
      {icon}
    </span>
  );
}
