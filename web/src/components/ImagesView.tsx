import { useEffect, useId, useMemo, useState } from "react";
import { ExternalLinkIcon, ImageIcon, PlusIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { dropHandlers, NoteField } from "@/components/ImageComposer";
import { ContainerPicker, fieldClass } from "@/components/ContainerPicker";
import { NativeSelect } from "@/components/ui/native-select";
import { ProjectSectionHeader } from "@/components/ProjectSectionHeader";
import { Button, buttonVariants } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { toast } from "@/components/ui/toaster";
import { api, ApiRequestError } from "@/lib/api";
import { formatRelativeTime } from "@/lib/dates";
import { t, useLocale, type Locale } from "@/lib/i18n";
import { imageFileIn } from "@/lib/images";
import { actions, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { SavedImage } from "../../../shared/images.ts";

/** A save that never answers would leave the form stuck. */
const soon = () => ({ signal: AbortSignal.timeout(30_000) });

const fileUrl = (image: SavedImage) => `/api/images/${image.id}/file`;

export function useVisibleImages() {
  const { projects, imageRevision, status } = useStore();
  const [images, setImages] = useState<SavedImage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const membership = [...projects.keys()].sort((a, b) => a - b).join(",");

  useEffect(() => {
    const controller = new AbortController();
    api<SavedImage[]>("GET", "/api/images", undefined, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setImages(result);
        setFailed(false);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [imageRevision, status, membership]);

  const visible = useMemo(() => images?.filter((image) => image.projectId === null || projects.has(image.projectId)) ?? null, [images, projects]);
  return { images: visible, projects, failed };
}

async function restoreImage(id: number, locale: Locale) {
  try {
    await api("POST", `/api/images/${id}/restore`);
    actions.invalidateImages();
  } catch {
    toast.error(t("links.actionError", locale));
  }
}

function changesTo(image: SavedImage, caption: string | null, projectId: number | null) {
  return {
    ...(caption !== image.caption && { caption }),
    ...(projectId !== image.projectId && { projectId }),
  };
}

function FullImage({ image }: { image: SavedImage }) {
  const locale = useLocale();
  return (
    <a href={fileUrl(image)} target="_blank" rel="noopener noreferrer" className="flex shrink-0 justify-center overflow-hidden rounded-xl bg-muted" aria-label={t("images.openFull", locale)}>
      <img
        src={fileUrl(image)} alt={image.caption ?? t("images.untitled", locale)} width={image.width} height={image.height}
        className="h-auto max-h-[55vh] w-auto max-w-full object-contain"
      />
    </a>
  );
}

function ImageDetails({ image, onClose }: { image: SavedImage; onClose: () => void }) {
  const { projects } = useStore();
  const locale = useLocale();
  const formId = useId();
  // Only what you touched is a draft. The rest follows the image, so a move made on another device shows here
  // (who will see the note) and saving doesn't undo it.
  const [draftCaption, setCaption] = useState<string | null>(null);
  const [draftPlace, setPlace] = useState<{ projectId: number | null } | null>(null);
  const caption = draftCaption ?? image.caption ?? "";
  const destination = draftPlace ? draftPlace.projectId : image.projectId;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const changes = changesTo(image, caption.trim() || null, destination);
  const changed = Object.keys(changes).length > 0;

  async function run(work: () => Promise<unknown>) {
    setPending(true);
    setError("");
    try {
      await work();
      actions.invalidateImages();
      onClose();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : t("links.actionError", locale));
      setPending(false);
    }
  }

  async function remove() {
    const approved = await confirm({
      title: t("images.delete", locale),
      description: t("images.deleteConfirm", locale),
      action: t("images.delete", locale),
      destructive: true,
    });
    if (!approved) return;
    await run(async () => {
      await api("DELETE", `/api/images/${image.id}`, undefined, soon());
      toast(t("images.deleted", locale), {
        action: { label: t("common.undo", locale), onAction: () => void restoreImage(image.id, locale) },
      });
    });
  }

  return (
    <ResponsiveSheet
      open onOpenChange={(open) => { if (!open) onClose(); }} title={t("images.details", locale)}
      description={formatRelativeTime(image.createdAt, locale)} dismissible={!pending} dialogClassName="w-[min(48rem,calc(100%-2rem))] gap-4" footer={null}
    >
      <FullImage image={image} />
      <form
        id={formId} className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (changed && !pending) void run(() => api("PATCH", `/api/images/${image.id}`, changes, soon()));
        }}
      >
        <fieldset disabled={pending} className="contents">
          <NoteField value={caption} onChange={(text) => setCaption(text === (image.caption ?? "") ? null : text)} />
          <ContainerPicker value={destination} onChange={(projectId) => setPlace(projectId === image.projectId ? null : { projectId })} projects={projects} />
        </fieldset>
        {destination === null && image.projectId !== null && <p className="text-xs text-muted-foreground">{t("images.movePrivate", locale)}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </form>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="ghost" className="text-destructive" disabled={pending} onClick={() => void remove()}>
          <Trash2Icon aria-hidden="true" />{t("images.delete", locale)}
        </Button>
        {image.sourceUrl && (
          <a href={image.sourceUrl} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ variant: "outline" }), "inline-flex items-center gap-2 no-underline")}>
            <ExternalLinkIcon aria-hidden="true" className="size-4" />{t("images.openSource", locale)}
          </a>
        )}
        <Button type="submit" form={formId} disabled={pending || !changed} className="ml-auto">{t("common.save", locale)}</Button>
      </div>
    </ResponsiveSheet>
  );
}

/** The open image. It stays open, with what you typed, while you can still see it: even if it no longer matches the filter. */
function useOpenImage(images: SavedImage[] | null) {
  const [openId, setOpenId] = useState<number | null>(null);
  const open = images?.find((image) => image.id === openId);
  if (openId !== null && images && !open) setOpenId(null); // gone: it shouldn't pop up again if it comes back
  const details = open && (
    // A file dropped on the open image isn't for the page behind it.
    <div className="contents" {...dropHandlers(() => undefined)}>
      <ImageDetails key={open.id} image={open} onClose={() => setOpenId(null)} />
    </div>
  );
  return { details, onOpen: setOpenId };
}

/** Rows of pictures at their own shape: each takes width in proportion, so a row lines up without cropping. */
function ImageGrid({ images, onOpen, strip = false }: { images: SavedImage[]; onOpen: (id: number) => void; strip?: boolean }) {
  const locale = useLocale();
  return (
      <ul className={cn("flex gap-2 md:gap-3", strip ? "overflow-x-auto p-1 [--row:8rem]" : "flex-wrap [--row:9rem] md:[--row:13rem]")}>
        {images.map((image) => {
          const ratio = Math.min(3, Math.max(0.45, image.width / image.height));
          return (
            <li
              key={image.id} className={cn("min-w-0", strip && "shrink-0")}
              style={{ flexGrow: strip ? 0 : ratio, flexBasis: `calc(var(--row) * ${ratio})`, aspectRatio: ratio }}
            >
              <button
                type="button" onClick={() => onOpen(image.id)} aria-label={image.caption ?? t("images.untitled", locale)} title={image.caption ?? undefined}
                className="block size-full overflow-hidden rounded-xl border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring active:opacity-80 md:hover:opacity-90"
              >
                <img src={fileUrl(image)} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
              </button>
            </li>
          );
        })}
        {/* Takes the rest of the last row, so a few pictures don't blow up to fill it. */}
        {!strip && <li aria-hidden="true" className="h-0 grow-[999]" />}
      </ul>
  );
}

const ALL = "all";
const PRIVATE = "private";
const placeOf = (image: SavedImage) => (image.projectId === null ? PRIVATE : String(image.projectId));

function Filters({ query, onQuery, place, onPlace, images }: {
  query: string;
  onQuery: (value: string) => void;
  place: string;
  onPlace: (value: string) => void;
  images: SavedImage[];
}) {
  const { projects } = useStore();
  const locale = useLocale();
  const used = new Set(images.map(placeOf));
  return (
    <div className="flex flex-col gap-2 md:flex-row">
      <label className="flex h-10 items-center gap-2 rounded-xl bg-[var(--app-surface)] px-3 text-muted-foreground md:h-9 md:flex-1 md:rounded-lg md:border md:bg-background">
        <SearchIcon aria-hidden="true" className="size-4 shrink-0" />
        <input
          type="search" value={query} onChange={(event) => onQuery(event.target.value)}
          placeholder={t("images.search", locale)} aria-label={t("images.search", locale)}
          className="h-full min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground md:text-sm"
        />
      </label>
      <NativeSelect value={place} onChange={(event) => onPlace(event.target.value)} aria-label={t("images.filter", locale)} wrapperClassName="md:w-52" className={cn(fieldClass, "h-10 py-0 md:h-9")}>
        <option value={ALL}>{t("images.all", locale)}</option>
        {(used.has(PRIVATE) || place === PRIVATE) && <option value={PRIVATE}>{t("links.privateGroup", locale)}</option>}
        {[...projects.values()]
          .filter((project) => used.has(String(project.id)) || place === String(project.id))
          .map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
      </NativeSelect>
    </div>
  );
}

function matchesQuery(image: SavedImage, needle: string): boolean {
  return `${image.caption ?? ""} ${image.sourceUrl ?? ""}`.toLocaleLowerCase().includes(needle);
}

function EmptyImages() {
  const locale = useLocale();
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
      <ImageIcon aria-hidden="true" className="mb-1 size-10 stroke-[1.5] text-muted-foreground/70" />
      <p className="text-base font-semibold text-foreground">{t("images.none", locale)}</p>
      <p className="max-w-xs text-sm text-muted-foreground">{t("images.emptyHint", locale)}</p>
    </div>
  );
}

function LoadError() {
  const locale = useLocale();
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {t("images.loadError", locale)}{" "}
      <button type="button" className="underline" onClick={() => actions.invalidateImages()}>{t("common.retry", locale)}</button>
    </p>
  );
}

function ImageResults({ images, place, onPlace, onOpen }: { images: SavedImage[]; place: string; onPlace: (value: string) => void; onOpen: (id: number) => void }) {
  const locale = useLocale();
  const [query, setQuery] = useState("");
  if (images.length === 0) return <EmptyImages />;
  const needle = query.trim().toLocaleLowerCase();
  const shown = images.filter((image) => (place === ALL || placeOf(image) === place) && matchesQuery(image, needle));
  return (
    <>
      <Filters query={query} onQuery={setQuery} place={place} onPlace={onPlace} images={images} />
      {shown.length > 0 ? <ImageGrid images={shown} onOpen={onOpen} /> : <p className="px-1 text-sm text-muted-foreground">{t("images.noResults", locale)}</p>}
    </>
  );
}

function ImagesHome() {
  const { imageComposer } = useStore();
  const { images, failed } = useVisibleImages();
  const locale = useLocale();
  const { projects } = useStore();
  const [chosen, setPlace] = useState(ALL);
  // The project may be gone, or no longer yours.
  const place = chosen === PRIVATE || projects.has(Number(chosen)) ? chosen : ALL;
  // A new picture goes where you're looking.
  const destination = place === ALL || place === PRIVATE ? null : Number(place);
  const { details, onOpen } = useOpenImage(images);
  const busy = imageComposer !== null || details !== undefined;

  useEffect(() => {
    if (busy) return; // the open form takes the paste itself, or it isn't for this page
    const onPaste = (event: ClipboardEvent) => {
      const file = imageFileIn(event.clipboardData?.files);
      if (!file) return;
      event.preventDefault();
      actions.openImageComposer(destination, file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [busy, destination]);

  return (
    <div
      className="task-view mx-auto flex min-h-full w-full max-w-[960px] flex-col gap-4 px-4 pt-0 pb-6 md:gap-6 md:px-8 md:py-8"
      {...dropHandlers((file) => actions.openImageComposer(destination, file))}
    >
      <div aria-hidden="true" className="ios-mobile-topbar flex items-center justify-end gap-2 md:hidden" />
      <header className="flex items-center justify-between gap-2">
        <h1 tabIndex={-1} data-list-heading className="text-2xl leading-tight font-semibold tracking-[-0.03em] outline-none md:text-2xl md:font-semibold md:tracking-[-0.025em]">
          {t("nav.images", locale)}
        </h1>
        <Button size="sm" className="hidden md:inline-flex" onClick={() => actions.openImageComposer(destination)}>
          <PlusIcon /><span>{t("images.new", locale)}</span>
        </Button>
      </header>
      {failed && <LoadError />}
      {images ? (
        <ImageResults images={images} place={place} onPlace={setPlace} onOpen={onOpen} />
      ) : (
        !failed && <p role="status" className="text-sm text-muted-foreground">{t("common.loading", locale)}</p>
      )}
      {details}
    </div>
  );
}

/** Starts again for each account: another one may sign in from another tab. */
export function ImagesHomeView() {
  return <ImagesHome key={useStore().user?.id} />;
}

function ImagesOf({ projectIds }: { projectIds: readonly number[] }) {
  const locale = useLocale();
  const { images } = useVisibleImages();
  const inProject = images?.filter((image) => image.projectId !== null && projectIds.includes(image.projectId));
  const { details, onOpen } = useOpenImage(images);
  return (
    <>
      {inProject && inProject.length > 0 && (
        <section className="flex min-w-0 flex-col gap-2" aria-label={t("nav.images", locale)}>
          <ProjectSectionHeader
            title={t("nav.images", locale)}
            action={{ label: t("images.new", locale), onClick: () => actions.openImageComposer(projectIds[0]) }}
          />
          <ImageGrid images={inProject} onOpen={onOpen} strip />
        </section>
      )}
      {details}
    </>
  );
}

/** The images of a project, or of all the projects a custom view joins (new ones go in the first). */
export function ProjectImages({ projectIds }: { projectIds: readonly number[] }) {
  return <ImagesOf key={useStore().user?.id} projectIds={projectIds} />;
}
