import { useState, type FormEvent } from "react";
import { Input } from "@ui-sdk/react/input";
import { CheckIcon, LayersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { CoverPicker } from "@/components/PageCover";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { t, tf, useLocale } from "@/lib/i18n";
import { PROJECT_EMOJIS } from "@/lib/project-style";
import { actions, prefsOf, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { VIEW_NAME_MAX, VIEW_PROJECTS_MAX, type CustomView, type ProjectCover } from "../../../shared/types.ts";

const QUICK_EMOJIS = PROJECT_EMOJIS.slice(0, 16);

/**
 * "New view" / "Edit view": a name, an optional emoji, and the projects it joins. The first project
 * picked is where new tasks go from the view.
 */
export function CustomViewDialog({
  open,
  onOpenChange,
  view,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Editing this view; a new one otherwise. */
  view?: CustomView;
}) {
  const locale = useLocale();
  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={view ? t("views.editTitle", locale) : t("views.newTitle", locale)}
      closeLabel={t("common.cancel", locale)}
      dialogClassName="max-w-md gap-4"
      footer={null}
    >
      {open && <CustomViewForm key={view?.id ?? "new"} view={view} onDone={() => onOpenChange(false)} />}
    </ResponsiveSheet>
  );
}

function CustomViewForm({ view, onDone }: { view?: CustomView; onDone: () => void }) {
  const { projects } = useStore();
  const locale = useLocale();
  const [name, setName] = useState(view?.name ?? "");
  const [icon, setIcon] = useState<string | null>(view?.icon ?? null);
  const [cover, setCover] = useState<ProjectCover | null>(view?.cover ?? null);
  const [picked, setPicked] = useState<number[]>(() => view?.projectIds ?? []);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  const available = [...projects.values()].filter((p) => !prefsOf(p.id).archived || picked.includes(p.id));
  const first = picked.length ? projects.get(picked[0]!) : undefined;

  function toggle(id: number) {
    setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : cur.length >= VIEW_PROJECTS_MAX ? cur : [...cur, id]));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    const trimmed = name.trim();
    if (!trimmed || picked.length === 0 || pending) return;
    setPending(true);
    setError("");
    try {
      if (view) await actions.updateCustomView(view.id, { name: trimmed, icon, cover, projectIds: picked });
      else await actions.createCustomView({ name: trimmed, icon, cover, projectIds: picked });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.saveError", locale));
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="flex flex-col items-center gap-3 pt-1">
        <div
          aria-hidden="true"
          className="flex size-16 items-center justify-center rounded-full bg-muted shadow-sm"
          style={icon ? undefined : { background: "var(--app-tint)", color: "#ffffff" }}
        >
          {icon ? <span className="text-2xl leading-none">{icon}</span> : <LayersIcon className="size-7 stroke-[2.2]" />}
        </div>
        <Input
          autoFocus={!view}
          value={name}
          onChange={(e) => setName(e.currentTarget.value)}
          placeholder={t("views.namePlaceholder", locale)}
          aria-label={t("views.name", locale)}
          required
          maxLength={VIEW_NAME_MAX}
          autoComplete="off"
          className="h-11 w-full rounded-xl bg-[var(--app-surface)] text-center text-base font-semibold md:h-10 md:rounded-lg md:bg-muted/45 md:text-base"
        />
        <div className="flex flex-wrap justify-center gap-1" role="group" aria-label={t("projectSettings.icon", locale)}>
          {QUICK_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              aria-label={emoji}
              aria-pressed={icon === emoji}
              onClick={() => setIcon(icon === emoji ? null : emoji)}
              className={cn(
                "inline-flex size-8 items-center justify-center rounded-full text-base transition-colors hover:bg-muted active:scale-90",
                icon === emoji && "bg-[var(--app-accent-soft)] ring-1.5 ring-[var(--app-tint)]",
              )}
            >
              {emoji}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <span aria-hidden="true" className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("cover.title", locale)}</span>
        <CoverPicker value={cover} onChange={setCover} />
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("views.projects", locale)}</span>
        <div className="ios-grouped-card max-h-[min(20rem,45vh)] overflow-y-auto" role="group" aria-label={t("views.projects", locale)}>
          {available.map((project) => {
            const on = picked.includes(project.id);
            return (
              <button
                key={project.id}
                type="button"
                role="checkbox"
                aria-checked={on}
                onClick={() => toggle(project.id)}
                className="ios-grouped-row flex min-h-[46px] w-full items-center gap-3 px-4 py-2 text-left active:bg-muted/50 md:hover:bg-muted/40"
              >
                <ProjectGlyph project={project} size="md" />
                <span className="min-w-0 flex-1 truncate text-base">{project.name}</span>
                <span
                  aria-hidden="true"
                  className={cn(
                    "inline-flex size-5 shrink-0 items-center justify-center rounded-full border",
                    on ? "border-transparent bg-[var(--app-tint)] text-white" : "border-muted-foreground/40",
                  )}
                >
                  {on && <CheckIcon className="size-3.5 stroke-[3]" />}
                </span>
              </button>
            );
          })}
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          {first ? tf("views.newTasksGo", { project: first.name }, locale) : t("views.pickHint", locale)}
        </p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" className="hidden sm:inline-flex" onClick={onDone}>
          {t("common.cancel", locale)}
        </Button>
        <Button
          type="submit"
          disabled={pending || !name.trim() || picked.length === 0}
          focusableWhenDisabled
          className="h-11 rounded-xl md:h-9 md:rounded-md"
        >
          {view ? t("common.save", locale) : t("views.create", locale)}
        </Button>
      </div>
    </form>
  );
}
