import { t, useLocale } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { NOTE_TITLE_MAX, type Project } from "../../../shared/types.ts";

export function CaptureProjectPicker({ value, onChange, projects, disabled }: {
  value: number | null;
  onChange: (value: number | null) => void;
  projects: Iterable<Project>;
  disabled?: boolean;
}) {
  const locale = useLocale();
  return (
    <label className="flex flex-col gap-1.5">
      <span className="app-field-label text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("links.destination", locale)}</span>
      <select
        className="app-field-control h-11 w-full min-w-0 rounded-xl border border-input bg-[var(--app-surface)] px-3 text-base md:h-9 md:rounded-lg md:text-sm"
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value ? Number(event.target.value) : null)}
      >
        <option value="">{t("links.private", locale)}</option>
        {Array.from(projects, (project) => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select>
      {value !== null && <span className="text-xs text-muted-foreground">{t("links.shared", locale)}</span>}
    </label>
  );
}

const captureInput = "w-full border-0 bg-transparent px-4 py-3 text-[17px] leading-snug text-foreground outline-none placeholder:text-muted-foreground";
const fieldsClass = "app-form-field-stack ios-grouped-card flex flex-col md:rounded-lg md:border";

export function CaptureLinkFields({ url, title, onUrl, onTitle, disabled, shortUrl }: {
  url: string;
  title: string;
  onUrl: (url: string) => void;
  onTitle: (title: string) => void;
  disabled?: boolean;
  shortUrl?: boolean;
}) {
  const locale = useLocale();
  return (
    <div className={fieldsClass}>
      <label className="app-form-field ios-grouped-row">
        <span className="app-field-caption sr-only">{t("links.url", locale)}</span>
        <input className={cn(captureInput, "font-medium")} value={url} onChange={(e) => onUrl(e.target.value)} type={shortUrl ? "text" : "url"} inputMode="url" required maxLength={4096} placeholder="https://…" autoCapitalize="none" autoCorrect="off" spellCheck={false} disabled={disabled} />
      </label>
      <label className="app-form-field ios-grouped-row">
        <span className="app-field-caption sr-only">{t("links.title", locale)}</span>
        <input className={captureInput} value={title} onChange={(e) => onTitle(e.target.value)} maxLength={200} placeholder={t("links.title", locale)} disabled={disabled} />
      </label>
    </div>
  );
}

export function CaptureNoteFields({ title, body, onTitle, onBody, disabled }: {
  title: string;
  body: string;
  onTitle: (title: string) => void;
  onBody: (body: string) => void;
  disabled?: boolean;
}) {
  const locale = useLocale();
  return (
    <div className={fieldsClass}>
      <label className="app-form-field ios-grouped-row">
        <span className="app-field-caption sr-only">{t("capture.noteTitle", locale)}</span>
        <input className={captureInput} value={title} onChange={(e) => onTitle(e.target.value)} maxLength={NOTE_TITLE_MAX} disabled={disabled} />
      </label>
      <label className="app-form-field ios-grouped-row">
        <span className="app-field-caption sr-only">{t("capture.kindNote", locale)}</span>
        <textarea className={cn(captureInput, "block min-h-28 resize-y")} value={body} onChange={(e) => onBody(e.target.value)} rows={3} placeholder={t("capture.notePlaceholder", locale)} disabled={disabled} />
      </label>
    </div>
  );
}
