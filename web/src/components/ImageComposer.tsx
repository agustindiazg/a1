import { useEffect, useState, type DragEvent, type FormEvent } from "react";
import { ClipboardPasteIcon, ImagePlusIcon } from "lucide-react";
import { ContainerPicker, fieldClass } from "@/components/ContainerPicker";
import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { toast } from "@/components/ui/toaster";
import { ApiRequestError } from "@/lib/api";
import { t, useLocale, type Locale } from "@/lib/i18n";
import { canPasteImage, imageFileIn, prepareImage, readCopiedImage, UnreadableImageError, uploadImage, type PreparedImage } from "@/lib/images";
import { actions, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { IMAGE_CAPTION_MAX, type SavedImage } from "../../../shared/images.ts";

/** Accepts a picture dropped from the computer or another page; leaves other drags alone. */
export function dropHandlers(onFile: (file: File) => void) {
  return {
    onDragOver(event: DragEvent) {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    },
    onDrop(event: DragEvent) {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault(); // otherwise the browser leaves the app to open the file
      event.stopPropagation();
      const file = imageFileIn(event.dataTransfer.files);
      if (file) onFile(file);
      else toast.error(t("images.unreadable"));
    },
  };
}

export function NoteField({ value, onChange, onBlur }: { value: string; onChange: (value: string) => void; onBlur?: () => void }) {
  const locale = useLocale();
  return (
    <textarea
      className={cn(fieldClass, "resize-none")} rows={2} maxLength={IMAGE_CAPTION_MAX} value={value}
      onChange={(event) => onChange(event.target.value)} onBlur={onBlur}
      placeholder={t("images.note", locale)} aria-label={t("images.note", locale)}
    />
  );
}

function uploadError(error: unknown, locale: Locale): string {
  if (error instanceof UnreadableImageError) return t("images.unreadable", locale);
  if (error instanceof ApiRequestError && error.status === 503) return t("images.notSetUp", locale);
  if (error instanceof ApiRequestError && error.status === 507) return t("images.full", locale);
  return error instanceof ApiRequestError && error.status < 500 ? error.message : t("images.uploadError", locale);
}

/** The picture being added, or the place to choose, drop or paste one. */
function PicturePicker({ preview, busy, onFile }: { preview: string | null; busy: boolean; onFile: (file: File) => void }) {
  const locale = useLocale();
  return (
    <label className={cn("flex min-h-40 cursor-pointer flex-col items-center justify-center gap-2 overflow-hidden rounded-xl border border-input bg-muted/40 text-center text-sm text-muted-foreground focus-within:ring-2 focus-within:ring-ring hover:bg-muted/70", !preview && "border-dashed p-4")}>
      {preview ? (
        <img src={preview} alt={t("images.preview", locale)} className="max-h-[40vh] w-full object-contain" />
      ) : (
        <>
          <ImagePlusIcon aria-hidden="true" className="size-7 stroke-[1.5]" />
          <span className="font-medium text-foreground">{t("images.choose", locale)}</span>
          <span className="hidden md:inline">{t("images.chooseHint", locale)}</span>
        </>
      )}
      <input
        type="file" accept="image/*" className="sr-only" disabled={busy} aria-label={t("images.choose", locale)}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) onFile(file);
        }}
      />
    </label>
  );
}

function PasteButton({ busy, onFile }: { busy: boolean; onFile: (file: File) => void }) {
  const locale = useLocale();
  async function paste() {
    try {
      const file = await readCopiedImage();
      if (file) onFile(file);
      else toast.error(t("images.nothingCopied", locale));
    } catch {
      // The person said no to the browser's question, or it couldn't read the picture.
      toast.error(t("images.pasteError", locale));
    }
  }
  if (!canPasteImage()) return null;
  return (
    <Button type="button" variant="outline" disabled={busy} onClick={() => void paste()} className="h-11 w-full md:h-9">
      <ClipboardPasteIcon aria-hidden="true" />{t("images.paste", locale)}
    </Button>
  );
}

/** A file dropped beside the form would make the browser leave the app to open it. */
function useStrayDrops() {
  useEffect(() => {
    const ignore = (event: globalThis.DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", ignore);
    window.addEventListener("drop", ignore);
    return () => {
      window.removeEventListener("dragover", ignore);
      window.removeEventListener("drop", ignore);
    };
  }, []);
}

type Preparing = { picture: PreparedImage | null; preview: string | null; problem: string };
const NOT_READY: Preparing = { picture: null, preview: null, problem: "" };

/** Scales the chosen file down in the background. Until it's done (or for no file) there is no picture. */
function usePreparedImage(file: File | null): Preparing {
  const locale = useLocale();
  const [done, setDone] = useState<Preparing & { file: File | null }>({ file: null, ...NOT_READY });
  useEffect(() => {
    if (!file) return;
    let preview: string | null = null;
    let stale = false;
    prepareImage(file)
      .then((picture) => {
        if (stale) return;
        preview = URL.createObjectURL(picture.blob);
        setDone({ file, picture, preview, problem: "" });
      })
      .catch((err: unknown) => { if (!stale) setDone({ file, ...NOT_READY, problem: uploadError(err, locale) }); });
    return () => {
      stale = true;
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [file, locale]);
  return done.file === file ? done : NOT_READY;
}

type ComposerProps = { projectId: number | null; initialFile: File | null; onSaved: ((image: SavedImage) => void) | undefined; onClose: () => void };

function ImageComposer({ projectId, initialFile, onSaved, onClose }: ComposerProps) {
  const { projects } = useStore();
  const locale = useLocale();
  const [file, setFile] = useState(initialFile);
  const { picture, preview, problem } = usePreparedImage(file);
  const [caption, setCaption] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [destination, setDestination] = useState(projectId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (pending) return;
    const onPaste = (event: ClipboardEvent) => {
      const pasted = imageFileIn(event.clipboardData?.files);
      if (!pasted) return;
      event.preventDefault();
      setFile(pasted);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [pending]);
  useStrayDrops();

  const canSave = picture !== null && (destination === null || projects.has(destination));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!picture || !canSave || pending) return;
    setPending(true);
    setError("");
    try {
      const saved = await uploadImage(picture, { caption: caption.trim() || null, sourceUrl: sourceUrl.trim() || null, projectId: destination });
      actions.invalidateImages();
      onSaved?.(saved);
      onClose();
    } catch (err) {
      setError(uploadError(err, locale));
      setPending(false);
    }
  }

  return (
    <ResponsiveSheet
      open onOpenChange={(open) => { if (!open) onClose(); }} title={t("images.new", locale)}
      closeLabel={t("common.cancel", locale)} dismissible={!pending} dialogClassName="max-w-md gap-4" footer={null}
    >
      <form
        onSubmit={(event) => void save(event)} className="flex min-h-0 flex-col gap-3"
        {...dropHandlers((dropped) => { if (!pending) setFile(dropped); })}
      >
        {/* What is being uploaded can't change until it's done: the note and place shown are the ones it's saved with. */}
        <fieldset disabled={pending} className="contents">
          <PicturePicker preview={preview} busy={pending} onFile={setFile} />
          <PasteButton busy={pending} onFile={setFile} />
          <NoteField value={caption} onChange={setCaption} />
          <input
            className={fieldClass} type="url" maxLength={2048} value={sourceUrl} onChange={(event) => setSourceUrl(event.target.value)}
            placeholder={t("images.source", locale)} aria-label={t("images.source", locale)} autoCapitalize="none" autoCorrect="off"
          />
          <ContainerPicker value={destination} onChange={setDestination} projects={projects} />
        </fieldset>
        {(problem || error) && <p role="alert" className="text-sm text-destructive">{problem || error}</p>}
        <Button type="submit" disabled={pending || !canSave} className="h-11 w-full md:h-9 md:w-auto md:self-end">
          {t(pending ? "images.uploading" : "images.save", locale)}
        </Button>
      </form>
    </ResponsiveSheet>
  );
}

export function ImageComposerDialog() {
  const { imageComposer } = useStore();
  return imageComposer && <ImageComposer projectId={imageComposer.projectId} initialFile={imageComposer.file} onSaved={imageComposer.onSaved} onClose={() => actions.closeImageComposer()} />;
}
