import type { ReactNode } from "react";
import { ChevronRightIcon, PlusIcon } from "lucide-react";

/** Body shared by note and link rows; the caller supplies its native button or anchor. */
export const groupedEntryTargetClass = "app-grouped-entry flex min-h-[56px] w-full min-w-0 items-center gap-3 px-3.5 py-2.5 text-left";

export function GroupedEntryContent({ icon, title, subtitle, tags, trailing, chevron = false }: {
  icon: ReactNode;
  title: string;
  subtitle?: string;
  /** A line under the subtitle (the item's tag pills). */
  tags?: ReactNode;
  trailing?: ReactNode;
  chevron?: boolean;
}) {
  return (
    <>
      <span aria-hidden="true" className="app-entry-icon inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-[16px]">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[16px] md:text-[14.5px] md:font-medium">{title}</span>
        {subtitle && <span className="truncate text-[13px] text-muted-foreground md:text-[12.5px]">{subtitle}</span>}
        {tags}
      </span>
      {trailing && <span className="shrink-0 text-[12.5px] text-muted-foreground tabular-nums">{trailing}</span>}
      {chevron && <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/45 md:hidden" />}
    </>
  );
}

export function GroupedCreateRow({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="ios-grouped-row flex min-h-[48px] w-full items-center gap-3 px-3.5 py-2 text-left text-[15px] font-semibold text-[var(--app-tint)] active:bg-muted/50 md:text-[14px] md:hover:bg-muted/40"
    >
      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--app-accent-soft)]">
        <PlusIcon aria-hidden="true" className="size-4 stroke-[2.35]" />
      </span>
      <span>{label}</span>
    </button>
  );
}
