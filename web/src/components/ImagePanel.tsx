import { useState } from "react";
import { Trash2Icon } from "lucide-react";
import { ContainerPicker } from "@/components/ContainerPicker";
import { NoteField } from "@/components/ImageComposer";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/components/ui/toaster";
import { api, ApiRequestError } from "@/lib/api";
import { formatRelativeTime } from "@/lib/dates";
import { t, tf, useLocale, type Locale } from "@/lib/i18n";
import { imageFileUrl } from "@/lib/images";
import { actions, useStore } from "@/lib/store";
import type { SavedImage } from "../../../shared/images.ts";

type Change = { caption: string | null } | { projectId: number | null };

/** Whether it worked. If not, says why. */
async function attempt(work: () => Promise<unknown>, locale: Locale): Promise<boolean> {
  try {
    await work();
    actions.invalidateImages();
    return true;
  } catch (err) {
    toast.error(err instanceof ApiRequestError ? err.message : t("links.actionError", locale));
    return false;
  }
}

/** Gives up on a save that never answers. */
const soon = () => ({ signal: AbortSignal.timeout(30_000) });
const change = (id: number, to: Change, locale: Locale) => attempt(() => api("PATCH", `/api/images/${id}`, to, soon()), locale);

/** Whether it was deleted. */
async function remove(image: SavedImage, locale: Locale): Promise<boolean> {
  const approved = await confirm({
    title: t("images.delete", locale),
    description: t("images.deleteConfirm", locale),
    action: t("images.delete", locale),
    destructive: true,
  });
  if (!approved || !(await attempt(() => api("DELETE", `/api/images/${image.id}`, undefined, soon()), locale))) return false;
  toast(t("images.deleted", locale), {
    action: {
      label: t("common.undo", locale),
      onAction: () => void attempt(() => api("POST", `/api/images/${image.id}/restore`, undefined, soon()), locale),
    },
  });
  return true;
}

type Draft<T> = { value: T; over?: { value: T } };

/**
 * What you changed, shown until the image comes back with it. `over` is what it replaced, set once it is sent:
 * from then on any other saved value is news, from this change or from another device, and the draft is done.
 */
function useDraft<T>(saved: T) {
  const [draft, setDraft] = useState<Draft<T> | null>(null);
  const done = draft?.over !== undefined && draft.over.value !== saved;
  if (done) setDraft(null);
  return { shown: draft && !done ? draft.value : saved, draft, setDraft };
}

/** The image's note and where it's saved. Each saves by itself: the note as you leave it. */
export function ImagePanel({ image, onDeleted }: { image: SavedImage; onDeleted?: () => void }) {
  const { projects } = useStore();
  const locale = useLocale();
  const { shown: caption, draft: note, setDraft: setNote } = useDraft(image.caption);
  const { shown: place, setDraft: setPlace } = useDraft(image.projectId);

  async function saveNote() {
    if (!note || note.over) return;
    const text = note.value?.trim() ?? "";
    const written = text === "" ? null : text;
    if (written === image.caption) return setNote(null);
    setNote({ value: written, over: { value: image.caption } });
    // Refused: what you wrote stays, to try again, unless you went on writing.
    if (!(await change(image.id, { caption: written }, locale))) setNote((now) => (now?.over ? note : now));
  }

  async function move(projectId: number | null) {
    const from = image.projectId;
    setPlace({ value: projectId, over: { value: from } });
    if (!(await change(image.id, { projectId }, locale))) return setPlace(null);
    const name = projectId === null ? t("images.private", locale) : projects.get(projectId)?.name ?? "";
    toast(tf("images.moved", { place: name }, locale), {
      action: {
        label: t("common.undo", locale),
        onAction: () => {
          setPlace(null); // the move may not have come back yet
          void change(image.id, { projectId: from }, locale);
        },
      },
    });
  }

  return (
    <>
      <NoteField value={caption ?? ""} onChange={(value) => setNote({ value })} onBlur={() => void saveNote()} />
      <ContainerPicker value={place} onChange={(projectId) => void move(projectId)} projects={projects} />
      <p className="text-xs text-muted-foreground">
        {formatRelativeTime(image.createdAt, locale)} ·{" "}
        <a href={imageFileUrl(image)} target="_blank" rel="noopener noreferrer" className="text-inherit">{t("images.openFull", locale)}</a>
      </p>
      <Button type="button" variant="ghost" className="-ml-3 h-11 self-start px-3 text-destructive md:h-9" onClick={() => void remove(image, locale).then((deleted) => { if (deleted) onDeleted?.(); })}>
        <Trash2Icon aria-hidden="true" />{t("images.delete", locale)}
      </Button>
    </>
  );
}
