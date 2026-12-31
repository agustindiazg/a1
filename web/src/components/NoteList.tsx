import { Menu, MenuContent, MenuItem, MenuItemIcon, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { EllipsisIcon, FileTextIcon, Trash2Icon } from "lucide-react";
import { GroupedEntryContent, groupedEntryTargetClass } from "@/components/GroupedEntry";
import { NoteMoveMenu } from "@/components/NoteMoveMenu";
import { ProjectSectionHeader } from "@/components/ProjectSectionHeader";
import { buttonVariants } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { actions, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { TagPills, useTagColors } from "@/components/TagField";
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

/** Moves or deletes a note without opening it. Deleting doesn't ask first, like in the note itself: the notice that follows can undo it. */
export function NoteMenu({ note, className }: { note: NoteMeta; className?: string }) {
  const locale = useLocale();
  return (
    <Menu presentation="auto" onAction={(value) => value === "delete" && void actions.deleteNote(note.id)}>
      <MenuTrigger aria-label={t("notes.options", locale)} className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "size-10 shrink-0 md:size-8", className)}>
        <EllipsisIcon aria-hidden="true" />
      </MenuTrigger>
      <MenuContent align="end" collisionPadding={8}>
        <NoteMoveMenu projectId={note.projectId} onMove={(projectId) => void actions.updateNoteMeta(note.id, { projectId })} />
        <MenuSeparator />
        <MenuItem value="delete" destructive>
          <MenuItemIcon>
            <Trash2Icon />
          </MenuItemIcon>
          {t("notes.delete", locale)}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

function NoteRow({ note, snippet }: { note: NoteMeta; snippet?: string }) {
  const locale = useLocale();
  const colors = useTagColors(note.projectId);
  const preview = snippet ?? note.excerpt;
  return (
    <div className="ios-grouped-row flex min-w-0 items-center active:bg-muted/50 md:hover:bg-muted/40">
      <button type="button" onClick={() => actions.openNote(note.id)} className={cn(groupedEntryTargetClass, "flex-1")}>
        <GroupedEntryContent
          icon={<NoteIcon note={note} className="size-4" />}
          title={note.title}
          subtitle={preview}
          tags={<TagPills tags={note.tags} colors={colors} size="sm" className="mt-1 flex-nowrap overflow-hidden" />}
          trailing={formatRelativeTime(note.updatedAt, locale)}
        />
      </button>
      <NoteMenu note={note} className="mr-2" />
    </div>
  );
}

/** A card of note rows. */
export function NoteList({ notes, snippets }: { notes: readonly NoteMeta[]; snippets?: ReadonlyMap<number, string> }) {
  if (notes.length === 0) return null;
  return (
    <div className="ios-grouped-card">
      {notes.map((n) => (
        <NoteRow key={n.id} note={n} snippet={snippets?.get(n.id)} />
      ))}
    </div>
  );
}

/** The notes of all the projects a custom view joins (new ones go in the first). Shows nothing until there is one. */
export function ProjectNotes({ projectIds }: { projectIds: readonly number[] }) {
  const { notes } = useStore();
  const locale = useLocale();
  const inProject = [...notes.values()].filter((n) => n.projectId !== null && projectIds.includes(n.projectId)).sort(byRecent);
  if (inProject.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" aria-label={t("nav.notes", locale)}>
      <ProjectSectionHeader
        title={t("nav.notes", locale)}
        action={{ label: t("notes.new", locale), onClick: () => void actions.createNote(projectIds[0]!) }}
      />
      <NoteList notes={inProject} />
    </section>
  );
}
