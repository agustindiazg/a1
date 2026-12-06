import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { CheckIcon, ListFilterIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { t, useLocale } from "@/lib/i18n";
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
 * Manual / Priority / Due date (or Time) picker, plus optional on/off view options below it.
 * Collapses to a quiet filter icon while the view's default order is active.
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
}: {
  value: ProjectSortMode;
  onChange: (next: ProjectSortMode) => void;
  defaultMode?: ProjectSortMode;
  dueLabel?: string;
  options?: ViewOption[];
  onToggleOption?: (value: string) => void;
  iconOnly?: boolean;
  triggerClassName?: string;
}) {
  const locale = useLocale();
  const quiet = iconOnly || value === defaultMode;
  return (
    <Menu
      presentation="auto"
      onAction={(v) => {
        if (options.some((o) => o.value === v)) onToggleOption?.(v);
        else onChange(v as ProjectSortMode);
      }}
    >
      <MenuTrigger
        aria-label={t("sort.label", locale)}
        title={t("sort.label", locale)}
        className={
          triggerClassName ??
          buttonVariants({
            variant: quiet ? "ghost" : "outline",
            size: quiet ? "icon-sm" : "sm",
            className: quiet ? "text-muted-foreground" : "h-8 gap-1.5 text-xs",
          })
        }
      >
        <ListFilterIcon aria-hidden="true" className={triggerClassName ? undefined : "size-3.5"} />
        {!quiet && <span>{sortLabel(value, locale, dueLabel)}</span>}
      </MenuTrigger>
      <MenuContent align="end" collisionPadding={8}>
        {MODES.map((m) => (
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
      </MenuContent>
    </Menu>
  );
}
