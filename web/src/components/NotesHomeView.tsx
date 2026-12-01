import { useEffect, useMemo, useState } from "react";
import { LockIcon, NotebookTextIcon, PlusIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MobileTopActions } from "@/components/MobileTopActions";
import { NoteList, byRecent } from "@/components/NoteList";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { api } from "@/lib/api";
import { t, useLocale } from "@/lib/i18n";
import { actions, prefsOf, useStore } from "@/lib/store";
import type { NoteMeta, NoteSearchResult } from "../../../shared/types.ts";

/** "Notas": every note you can see, private first, then by project; with full-text search. */
export function NotesHomeView() {
  const { notes, projects } = useStore();
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<NoteSearchResult[] | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults(null);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      api<NoteSearchResult[]>("GET", `/api/notes/search?q=${encodeURIComponent(q)}&limit=30`, undefined, { signal: ctrl.signal })
        .then(setResults)
        .catch(() => {});
    }, 180);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query]);

  const groups = useMemo(() => {
    const all = [...notes.values()].sort(byRecent);
    const privateNotes = all.filter((n) => n.projectId === null);
    const byProject: { projectId: number; notes: NoteMeta[] }[] = [];
    for (const p of projects.values()) {
      if (prefsOf(p.id).archived) continue;
      const inProject = all.filter((n) => n.projectId === p.id);
      if (inProject.length > 0) byProject.push({ projectId: p.id, notes: inProject });
    }
    return { privateNotes, byProject, total: all.length };
  }, [notes, projects]);

  const searching = results !== null;
  const searchNotes = (results ?? []).map((r) => notes.get(r.note.id) ?? r.note);
  const snippets = new Map((results ?? []).map((r) => [r.note.id, r.snippet]));

  return (
    <div className="task-view mx-auto flex w-full max-w-[960px] flex-col gap-5 px-4 pt-0 pb-6 md:gap-6 md:px-10 md:py-8">
      <div className="ios-mobile-topbar flex items-center justify-end gap-2 md:hidden">
        <div className="ios-glass-cluster liquid-glass">
          <button type="button" className="ios-glass-icon-btn" aria-label={t("notes.new", locale)} onClick={() => void actions.createNote(null)}>
            <PlusIcon aria-hidden="true" />
          </button>
        </div>
        <MobileTopActions />
      </div>

      <header className="flex items-center justify-between gap-2">
        <h1
          tabIndex={-1}
          data-list-heading
          className="text-[32px] leading-[1.12] font-bold tracking-[-0.03em] outline-none md:text-[28px] md:font-semibold md:tracking-[-0.025em]"
        >
          {t("nav.notes", locale)}
        </h1>
        <Button size="sm" className="hidden md:inline-flex" onClick={() => void actions.createNote(null)}>
          <PlusIcon />
          <span>{t("notes.new", locale)}</span>
        </Button>
      </header>

      {groups.total > 0 && (
        <label className="flex h-10 items-center gap-2 rounded-xl bg-[var(--app-surface)] px-3 text-muted-foreground md:h-9 md:rounded-lg md:border md:bg-background">
          <SearchIcon aria-hidden="true" className="size-4 shrink-0" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("notes.searchPlaceholder", locale)}
            aria-label={t("notes.searchPlaceholder", locale)}
            className="h-full min-w-0 flex-1 bg-transparent text-[16px] text-foreground outline-none placeholder:text-muted-foreground md:text-[14px]"
          />
        </label>
      )}

      {searching ? (
        searchNotes.length > 0 ? (
          <NoteList notes={searchNotes} snippets={snippets} />
        ) : (
          <p className="px-1 text-[14px] text-muted-foreground">{t("notes.noResults", locale)}</p>
        )
      ) : groups.total === 0 ? (
        <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
          <span className="inline-flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
            <NotebookTextIcon aria-hidden="true" className="size-6" />
          </span>
          <p className="text-[17px] font-semibold">{t("notes.empty", locale)}</p>
          <p className="max-w-sm text-[14px] text-muted-foreground">{t("notes.emptyHint", locale)}</p>
          <Button className="mt-2" onClick={() => void actions.createNote(null)}>
            <PlusIcon />
            <span>{t("notes.new", locale)}</span>
          </Button>
        </div>
      ) : (
        <>
          <section className="flex flex-col gap-2">
            <h2 className="flex items-center gap-1.5 px-2 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase md:px-0">
              <LockIcon aria-hidden="true" className="size-3.5" />
              {t("notes.private", locale)}
            </h2>
            <NoteList notes={groups.privateNotes} onCreate={() => void actions.createNote(null)} />
          </section>
          {groups.byProject.map(({ projectId, notes: inProject }) => {
            const project = projects.get(projectId)!;
            return (
              <section key={projectId} className="flex flex-col gap-2">
                <h2 className="flex items-center gap-1.5 px-2 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase md:px-0">
                  <button type="button" onClick={() => actions.selectProject(projectId)} className="inline-flex items-center gap-1.5 hover:text-foreground">
                    {(project.icon || project.color) && <ProjectGlyph project={project} size="sm" fallback={null} />}
                    {project.name}
                  </button>
                </h2>
                <NoteList notes={inProject} />
              </section>
            );
          })}
        </>
      )}
    </div>
  );
}
