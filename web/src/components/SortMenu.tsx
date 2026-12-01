import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { ArrowUpDownIcon, CheckIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { t, useLocale } from "@/lib/i18n";
import type { ProjectSortMode } from "../../../shared/types.ts";

const MODES = ["manual", "priority", "due"] as const;

function sortLabel(mode: ProjectSortMode, locale: ReturnType<typeof useLocale>): string {
  return mode === "manual" ? t("sort.manual", locale) : mode === "priority" ? t("sort.priority", locale) : t("sort.due", locale);
}

export type ViewOption = { value: string; label: string; checked: boolean };

/**
 * Manual / Priority / Due date picker, plus optional on/off view options below it.
 * Collapses to a quiet icon while the view's default order is active.
 */
export function SortMenu({
  value,
  onChange,
  defaultMode = "manual",
  options = [],
  onToggleOption,
}: {
  value: ProjectSortMode;
  onChange: (next: ProjectSortMode) => void;
  defaultMode?: ProjectSortMode;
  options?: ViewOption[];
  onToggleOption?: (value: string) => void;
}) {
  const locale = useLocale();
  const quiet = value === defaultMode;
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
        className={buttonVariants({
          variant: quiet ? "ghost" : "outline",
          size: quiet ? "icon-sm" : "sm",
          className: quiet ? "text-muted-foreground" : "h-8 gap-1.5 text-xs",
        })}
      >
        <ArrowUpDownIcon className="size-3.5" />
        {!quiet && <span>{sortLabel(value, locale)}</span>}
      </MenuTrigger>
      <MenuContent align="end" collisionPadding={8}>
        {MODES.map((m) => (
          <MenuItem key={m} value={m}>
            <span>{sortLabel(m, locale)}</span>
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
