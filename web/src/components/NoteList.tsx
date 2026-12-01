import { ChevronRightIcon, FileTextIcon, PlusIcon } from "lucide-react";
import { formatRelativeTime } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { actions, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { NoteMeta } from "../../../shared/types.ts";

/** Newest first: the order notes show in everywhere. */
export function byRecent(a: NoteMeta, b: NoteMeta): number {
  return b.updatedAt - a.updatedAt || b.id - a.id;
}

export function NoteIcon({ note, className }: { note: Pick<NoteMeta, "icon">; className?: string }) {
  return note.icon ? (
    <span aria-hidden="true" className={cn("leading-none", className)}>
      {note.icon}
    </span>
  ) : (
    <FileTextIcon aria-hidden="true" className={cn("text-muted-foreground", className)} />
  );
}

function NoteRow({ note, snippet }: { note: NoteMeta; snippet?: string }) {
  const locale = useLocale();
  const preview = snippet ?? note.excerpt;
  return (
    <button
      type="button"
      onClick={() => actions.openNote(note.id)}
      className="ios-grouped-row flex min-h-[56px] w-full items-center gap-3 px-3.5 py-2.5 text-left active:bg-muted/50 md:hover:bg-muted/40"
    >
      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-[16px]">
        <NoteIcon note={note} className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[16px] md:text-[14.5px] md:font-medium">{note.title}</span>
        {preview && <span className="truncate text-[13px] text-muted-foreground md:text-[12.5px]">{preview}</span>}
      </span>
      <span className="shrink-0 text-[12.5px] text-muted-foreground tabular-nums">{formatRelativeTime(note.updatedAt, locale)}</span>
      <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/45 md:hidden" />
    </button>
  );
}

/** A card of note rows, optionally with a "New note" row at the end. */
export function NoteList({
  notes,
  snippets,
  onCreate,
}: {
  notes: readonly NoteMeta[];
  snippets?: ReadonlyMap<number, string>;
  onCreate?: () => void;
}) {
  const locale = useLocale();
  if (notes.length === 0 && !onCreate) return null;
  return (
    <div className="ios-grouped-card">
      {notes.map((n) => (
        <NoteRow key={n.id} note={n} snippet={snippets?.get(n.id)} />
      ))}
      {onCreate && (
        <button
          type="button"
          onClick={onCreate}
          className="ios-grouped-row flex min-h-[48px] w-full items-center gap-3 px-3.5 py-2 text-left text-[15px] font-semibold text-[var(--app-tint)] active:bg-muted/50 md:text-[14px] md:hover:bg-muted/40"
        >
          <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-[var(--app-accent-soft)]">
            <PlusIcon aria-hidden="true" className="size-4 stroke-[2.35]" />
          </span>
          <span>{t("notes.new", locale)}</span>
        </button>
      )}
    </div>
  );
}

/** The notes of one project, above its tasks. Shows nothing until the project has a note. */
export function ProjectNotes({ projectId }: { projectId: number }) {
  const { notes } = useStore();
  const locale = useLocale();
  const inProject = [...notes.values()].filter((n) => n.projectId === projectId).sort(byRecent);
  if (inProject.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" aria-label={t("nav.notes", locale)}>
      <h2 className="px-2 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase md:px-0">{t("nav.notes", locale)}</h2>
      <NoteList notes={inProject} onCreate={() => void actions.createNote(projectId)} />
    </section>
  );
}
