import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { CheckIcon, ListFilterIcon } from "lucide-react";
import { useState } from "react";
import { handleTagFilterAction, TagColorsDialog, TagFilterItems } from "@/components/TagField";
import { buttonVariants } from "@/components/ui/button";
import { t, useLocale } from "@/lib/i18n";
import { tagKey } from "../../../shared/tags.ts";
import type { ProjectSortMode } from "../../../shared/types.ts";

const MODES = ["manual", "priority", "due"] as const;

function sortLabel(mode: ProjectSortMode, locale: ReturnType<typeof useLocale>, dueLabel?: string): string {
  return mode === "manual"
    ? t("sort.manual", locale)
    : mode === "priority"
      ? t("sort.priority", locale)
      : (dueLabel ?? t("sort.due", locale));
}

export type ViewOption = { value: string; label: string; checked: boolean };

/**
 * Manual / Priority / Due date (or Time) picker, plus optional on/off view options and a tag filter below it.
 * Collapses to a quiet filter icon while the view's default order is active and no tag is filtered.
 */
export function SortMenu({
  value,
  onChange,
  defaultMode = "manual",
  dueLabel,
  options = [],
  onToggleOption,
  iconOnly = false,
  triggerClassName,
  tags = [],
  activeTag = null,
  onTagChange,
  tagPlace,
  tagsOnly = false,
}: {
  value: ProjectSortMode;
  onChange: (next: ProjectSortMode) => void;
  defaultMode?: ProjectSortMode;
  dueLabel?: string;
  options?: ViewOption[];
  onToggleOption?: (value: string) => void;
  iconOnly?: boolean;
  triggerClassName?: string;
  /** Tags to filter by (the menu's "Filter by tag" group), the active one's key, and its setter. */
  tags?: readonly string[];
  activeTag?: string | null;
  onTagChange?: (key: string | null) => void;
  /** Where the tags live (a project), so the menu can offer "Tag colors…". */
  tagPlace?: number | null;
  /** Leaves out the orders: there are no tasks to sort. */
  tagsOnly?: boolean;
}) {
  const locale = useLocale();
  const [coloring, setColoring] = useState(false);
  const label = t(tagsOnly ? "tags.filter" : "sort.label", locale);
  const quiet = iconOnly || ((tagsOnly || value === defaultMode) && activeTag === null);
  const activeTagLabel = activeTag === null ? undefined : tags.find((tag) => tagKey(tag) === activeTag);
  return (
    <>
    <Menu
      presentation="auto"
      onAction={(v) => {
        if (onTagChange && handleTagFilterAction(v, activeTag, onTagChange, () => setColoring(true))) return;
        if (options.some((o) => o.value === v)) onToggleOption?.(v);
        else onChange(v as ProjectSortMode);
      }}
    >
      <MenuTrigger
        aria-label={label} title={label}
        className={
          triggerClassName ??
          buttonVariants({
            variant: quiet ? "ghost" : "outline",
            size: quiet ? "icon-sm" : "sm",
            className: quiet ? "text-muted-foreground" : "h-8 gap-2 text-xs",
          })
        }
      >
        <ListFilterIcon aria-hidden="true" className={triggerClassName ? undefined : "size-3.5"} />
        {!quiet && <span className="max-w-[160px] truncate">{(tagsOnly || value === defaultMode) && activeTagLabel ? activeTagLabel : sortLabel(value, locale, dueLabel)}</span>}
      </MenuTrigger>
      <MenuContent align="end" collisionPadding={8} className="max-h-[min(28rem,80vh)] overflow-y-auto">
        {!tagsOnly && MODES.map((m) => (
          <MenuItem key={m} value={m}>
            <span>{sortLabel(m, locale, dueLabel)}</span>
            {value === m && <CheckIcon aria-hidden="true" className="ml-auto size-3.5 text-muted-foreground" />}
          </MenuItem>
        ))}
        {options.length > 0 && <MenuSeparator />}
        {options.map((o) => (
          <MenuItem key={o.value} value={o.value}>
            <span>{o.label}</span>
            {o.checked && <CheckIcon aria-hidden="true" className="ml-auto size-3.5 text-muted-foreground" />}
          </MenuItem>
        ))}
        {!tagsOnly && tags.length > 0 && <MenuSeparator />}
        <TagFilterItems tags={tags} active={activeTag} colorsOf={tagPlace} />
      </MenuContent>
    </Menu>
    {tagPlace !== undefined && <TagColorsDialog open={coloring} onOpenChange={setColoring} projectId={tagPlace} tags={tags} />}
    </>
  );
}
