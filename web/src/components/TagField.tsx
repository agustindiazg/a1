import { useEffect, useId, useRef, useState } from "react";
import { PlusIcon, TagIcon, XIcon } from "lucide-react";
import { api } from "@/lib/api";
import { t, tf, useLocale } from "@/lib/i18n";
import { actions } from "@/lib/store";
import { cn } from "@/lib/utils";
import { cleanTag, tagKey, TAG_LIMIT, TAG_MAX_LENGTH, type TagEntity } from "../../../shared/tags.ts";

type Operation = (label: string, action: "add" | "remove") => void | Promise<void>;
type Scope = number | null | undefined;

const pill = "inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-foreground";
const control = "inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-medium text-[var(--app-tint)] hover:bg-muted/60";

export function TagLabels({ tags }: { tags?: readonly string[] }) {
  if (!tags?.length) return null;
  return <div className="flex flex-wrap gap-1.5">{tags.map((tag) => <span key={tagKey(tag)} className={cn(pill, "break-all")}>{tag}</span>)}</div>;
}

function TagField({ tags, projectId, change }: { tags: readonly string[]; projectId: Scope; change: Operation }) {
  const locale = useLocale();
  const editorId = useId();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState("");
  const [available, setAvailable] = useState<{ scope: Scope; labels: string[] }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const label = cleanTag(draft);
  const key = tagKey(label);
  const selected = new Set(tags.map(tagKey));
  const suggestions = (available?.scope === projectId ? available?.labels ?? [] : [])
    .filter((tag) => !selected.has(tagKey(tag)) && tagKey(tag).includes(key))
    .sort((a, b) => Number(tagKey(b).startsWith(key)) - Number(tagKey(a).startsWith(key)) || a.localeCompare(b, locale))
    .slice(0, 6);

  useEffect(() => {
    if (!open || projectId === undefined) return;
    const request = new AbortController();
    const query = projectId === null ? "" : `?projectId=${projectId}`;
    void api<string[]>("GET", `/api/tag-suggestions${query}`, undefined, { signal: request.signal })
      .then((labels) => { if (!request.signal.aborted) setAvailable({ scope: projectId, labels }); })
      .catch(() => {}); // Suggestions should never block writing a new tag.
    return () => request.abort();
  }, [open, projectId]);

  async function apply(value: string, action: "add" | "remove") {
    if (busy || !value || (action === "add" && (selected.has(tagKey(value)) || tags.length >= TAG_LIMIT))) return;
    setBusy(true);
    setError("");
    try {
      await change(value, action);
      if (action === "add") setDraft("");
    } catch {
      setError(t("tags.error", locale));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {!open ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <TagLabels tags={tags} />
          <button type="button" ref={triggerRef} className={control} aria-expanded={false} onClick={() => setOpen(true)}>
            <TagIcon aria-hidden="true" className="size-4" />{t(tags.length ? "tags.edit" : "tags.add", locale)}
          </button>
        </div>
      ) : (
        <div id={editorId} className="flex min-w-0 flex-col gap-2 rounded-xl border border-border/75 bg-[var(--app-surface)] p-2.5">
          <div className="flex items-center justify-between gap-2 px-1">
            <label htmlFor={`${editorId}-input`} className="text-xs font-semibold text-muted-foreground">{t("tags.label", locale)}</label>
            <button type="button" className="min-h-8 rounded-lg px-2 text-xs font-medium text-muted-foreground hover:bg-muted" aria-label={t("tags.finishEditing", locale)} aria-expanded={true} aria-controls={editorId} onClick={() => { setOpen(false); setDraft(""); setError(""); requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true })); }}>
              {t("tags.done", locale)}
            </button>
          </div>
          {tags.length > 0 && <div className="flex flex-wrap gap-1.5">
            {tags.map((tag) => (
              <button key={tagKey(tag)} type="button" className={cn(pill, "text-left break-all hover:bg-muted/65")} disabled={busy}
                aria-label={tf("tags.remove", { tag }, locale)} onClick={() => void apply(tag, "remove")}>
                {tag}<XIcon aria-hidden="true" className="size-3.5 shrink-0" />
              </button>
            ))}
          </div>}
          <div className="flex items-center gap-2">
            <input
              id={`${editorId}-input`} value={draft} maxLength={TAG_MAX_LENGTH}
              autoFocus autoComplete="off" placeholder={t("tags.placeholder", locale)}
              className="h-10 w-full min-w-0 rounded-lg border border-input bg-transparent px-2.5 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring md:text-sm"
              onChange={(event) => setDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                void apply(suggestions.find((tag) => tagKey(tag) === key) ?? label, "add");
              }}
            />
            <button type="button" className={cn(control, "size-10 shrink-0 justify-center disabled:opacity-40")}
              aria-label={t("tags.add", locale)} disabled={busy || !key || selected.has(key) || tags.length >= TAG_LIMIT}
              onClick={() => void apply(suggestions.find((tag) => tagKey(tag) === key) ?? label, "add")}>
              <PlusIcon aria-hidden="true" className="size-4" />
            </button>
          </div>
          {suggestions.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {suggestions.map((tag) => <button type="button" key={tagKey(tag)} className={cn(pill, "break-all hover:bg-muted/60")} disabled={busy} onClick={() => void apply(tag, "add")}>{tag}</button>)}
            </div>
          )}
        </div>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

export function DraftTags({ tags, onChange, projectId }: { tags: string[]; onChange: (tags: string[]) => void; projectId?: Scope }) {
  return <TagField tags={tags} projectId={projectId} change={(tag, action) => onChange(action === "add" ? [...tags, tag] : tags.filter((value) => tagKey(value) !== tagKey(tag)))} />;
}

export function EntityTags({ entity, id, tags = [], projectId }: { entity: TagEntity; id: number; tags?: string[]; projectId: number | null }) {
  if (id <= 0) return <TagLabels tags={tags} />;
  return <TagField key={`${entity}:${id}`} tags={tags} projectId={projectId} change={async (tag, action) => {
    await api("PATCH", `/api/${entity}/${id}/tags`, { tag, action });
    if (entity === "links") actions.invalidateLinks();
  }} />;
}

export function TagFilter({ tags, active, onChange }: { tags: string[]; active: string | null; onChange: (tag: string | null) => void }) {
  const locale = useLocale();
  if (!tags.length) return null;
  return (
    <div role="group" aria-label={t("tags.filter", locale)} className="flex flex-wrap items-center gap-1.5">
      <TagIcon aria-hidden="true" className="mx-1 size-4 text-muted-foreground" />
      {tags.map((tag) => {
        const value = tagKey(tag);
        const selected = active === value;
        return <button type="button" key={value} aria-pressed={selected} className={cn(pill, "break-all", selected && "bg-[var(--app-accent-soft)] ring-1 ring-[var(--app-tint)]")} onClick={() => onChange(selected ? null : value)}>{tag}</button>;
      })}
    </div>
  );
}
