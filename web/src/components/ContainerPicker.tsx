import { t, useLocale } from "@/lib/i18n";
import type { Project } from "../../../shared/types.ts";

/** Look of the inputs in the forms that add something. */
export const fieldClass =
  "w-full min-w-0 rounded-xl border border-input bg-[var(--app-surface)] px-3 py-2 text-base outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring md:rounded-lg md:text-sm";
export const fieldLabel = "text-xs font-semibold tracking-wide text-muted-foreground uppercase";

export function ContainerPicker({ value, onChange, projects, allowPrivate = true }: {
  value: number | null;
  onChange: (value: number | null) => void;
  projects: ReadonlyMap<number, Project>;
  allowPrivate?: boolean;
}) {
  const locale = useLocale();
  return (
    <label className="flex flex-col gap-2">
      <span className={fieldLabel}>{t("links.destination", locale)}</span>
      <select
        className="h-11 w-full min-w-0 rounded-xl border border-input bg-[var(--app-surface)] px-3 text-base md:h-9 md:rounded-lg md:text-sm"
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value ? Number(event.target.value) : null)}
      >
        {allowPrivate && <option value="">{t("links.private", locale)}</option>}
        {[...projects.values()].map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select>
      {value !== null && <span className="text-xs text-muted-foreground">{t("links.shared", locale)}</span>}
    </label>
  );
}
