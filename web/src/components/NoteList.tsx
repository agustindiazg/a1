import { FileTextIcon, PlusIcon } from "lucide-react";
import { GroupedCreateRow, GroupedEntryContent, groupedEntryTargetClass } from "@/components/GroupedEntry";
import { formatRelativeTime } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { actions, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { TagPills, useTagColors } from "@/components/TagField";
import { matchesTag } from "../../../shared/tags.ts";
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
  const colors = useTagColors(note.projectId);
  const preview = snippet ?? note.excerpt;
  return (
    <button
      type="button"
      onClick={() => actions.openNote(note.id)}
      className={cn("ios-grouped-row active:bg-muted/50 md:hover:bg-muted/40", groupedEntryTargetClass)}
    >
      <GroupedEntryContent
        icon={<NoteIcon note={note} className="size-4" />}
        title={note.title}
        subtitle={preview}
        tags={<TagPills tags={note.tags} colors={colors} size="sm" className="mt-1 flex-nowrap overflow-hidden" />}
        trailing={formatRelativeTime(note.updatedAt, locale)}
        chevron
      />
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
      {onCreate && <GroupedCreateRow label={t("notes.new", locale)} onClick={onCreate} />}
    </div>
  );
}

/** The notes of one project, above its tasks. Shows nothing until the project has a note. */
/** The notes of a project, or of all the projects a custom view joins (new ones go in the first). */
export function ProjectNotes({ projectIds, tag = null }: { projectIds: readonly number[]; tag?: string | null }) {
  const { notes } = useStore();
  const locale = useLocale();
  const inProject = [...notes.values()]
    .filter((n) => n.projectId !== null && projectIds.includes(n.projectId) && matchesTag(n, tag))
    .sort(byRecent);
  if (inProject.length === 0 || projectIds.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" aria-label={t("nav.notes", locale)}>
      <div className="flex items-center justify-between px-2 md:px-0">
        <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t("nav.notes", locale)}</h2>
        {tag === null && (
          <button
            type="button"
            aria-label={t("notes.new", locale)}
            title={t("notes.new", locale)}
            onClick={() => void actions.createNote(projectIds[0]!)}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <PlusIcon aria-hidden="true" className="size-3.5" />
          </button>
        )}
      </div>
      <NoteList notes={inProject} />
    </section>
  );
}
