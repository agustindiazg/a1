import { useEffect, useMemo, useState } from "react";
import { ImageIcon, PlusIcon, SearchIcon } from "lucide-react";
import { dropHandlers } from "@/components/ImageComposer";
import { ImageViewer } from "@/components/ImageViewer";
import { fieldClass } from "@/components/ContainerPicker";
import { NativeSelect } from "@/components/ui/native-select";
import { ProjectSectionHeader } from "@/components/ProjectSectionHeader";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { t, tf, useLocale } from "@/lib/i18n";
import { gallery, imageFileIn, imageThumbnailUrl } from "@/lib/images";
import { actions, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { SavedImage } from "../../../shared/images.ts";

/** The last ones loaded, so another project's page starts with its images instead of filling in. */
let lastImages: { userId: number | undefined; images: SavedImage[] } | null = null;

export function useVisibleImages() {
  const { projects, imageRevision, status, user } = useStore();
  const userId = user?.id;
  const [images, setImages] = useState(() => (lastImages?.userId === userId ? (lastImages?.images ?? null) : null));
  const [loadedFor, setLoadedFor] = useState("");
  const [failed, setFailed] = useState(false);
  const membership = [...projects.keys()].sort((a, b) => a - b).join(",");
  const request = `${imageRevision}:${status}:${membership}`;

  useEffect(() => {
    const controller = new AbortController();
    api<SavedImage[]>("GET", "/api/images", undefined, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        lastImages = { userId, images: result };
        setImages(result);
        setLoadedFor(request);
        setFailed(false);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [request, userId]);

  const visible = useMemo(() => images?.filter((image) => image.projectId === null || projects.has(image.projectId)) ?? null, [images, projects]);
  return { images: visible, projects, failed, /** They answer the latest request, not an earlier one. */ fresh: loadedFor === request };
}

type OpenImages = (id: number, among: SavedImage[]) => void;

/** The viewer, over the pictures you were looking at when you opened it. */
export function useImageViewer(images: SavedImage[] | null) {
  const [opened, setOpened] = useState<{ ids: number[]; currentId: number } | null>(null);
  const shown = useMemo(() => opened && images && gallery(opened.ids, opened.currentId, images), [opened, images]);
  if (shown && !shown.current) setOpened(null); // the last one is gone
  const viewer = opened && shown?.current && (
    // A file dropped on the open image isn't for the page behind it.
    <div className="contents" {...dropHandlers(() => undefined)}>
      <ImageViewer
        images={shown.images} current={shown.current}
        onChange={(currentId) => setOpened({ ...opened, currentId })}
        onClose={() => setOpened(null)}
      />
    </div>
  );
  const onOpen: OpenImages = (currentId, among) => setOpened({ ids: among.map((image) => image.id), currentId });
  return { viewer, onOpen };
}

/** A whole page, a custom view's row that scrolls sideways, or all of that row's: smaller, as the tasks come after. */
const GRID = {
  page: "flex-wrap [--row:9rem] md:[--row:13rem]",
  strip: "overflow-x-auto p-1 [--row:8rem]",
  section: "flex-wrap [--row:5.5rem] md:[--row:9rem]",
} as const;

/** Rows of pictures at their own shape: each takes width in proportion, so a row lines up without cropping. */
export function ImageGrid({ images, onOpen, layout = "page" }: { images: SavedImage[]; onOpen: OpenImages; layout?: keyof typeof GRID }) {
  const strip = layout === "strip";
  const locale = useLocale();
  return (
      <ul className={cn("flex gap-2 md:gap-3", GRID[layout])}>
        {images.map((image) => {
          const ratio = Math.min(3, Math.max(0.45, image.width / image.height));
          return (
            <li
              key={image.id} className={cn("min-w-0", strip && "shrink-0")}
              style={{ flexGrow: strip ? 0 : ratio, flexBasis: `calc(var(--row) * ${ratio})`, aspectRatio: ratio }}
            >
              <button
                type="button" onClick={() => onOpen(image.id, images)} aria-label={image.caption ?? t("images.untitled", locale)} title={image.caption ?? undefined}
                className="block size-full overflow-hidden rounded-xl border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring active:opacity-80 md:hover:opacity-90"
              >
                <img src={imageThumbnailUrl(image)} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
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

function ImageResults({ images, place, onPlace, onOpen }: { images: SavedImage[]; place: string; onPlace: (value: string) => void; onOpen: OpenImages }) {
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
  const { viewer, onOpen } = useImageViewer(images);
  const busy = imageComposer !== null || viewer !== null;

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
      {viewer}
    </div>
  );
}

/** Starts again for each account: another one may sign in from another tab. */
export function ImagesHomeView() {
  return <ImagesHome key={useStore().user?.id} />;
}

/** With more than these, a custom view's strip offers to show them all. */
const STRIP_ENOUGH = 3;

function ImagesOf({ projectIds }: { projectIds: readonly number[] }) {
  const locale = useLocale();
  const { images } = useVisibleImages();
  const inProject = images?.filter((image) => image.projectId !== null && projectIds.includes(image.projectId));
  const { viewer, onOpen } = useImageViewer(images);
  const [all, setAll] = useState(false);
  const many = (inProject?.length ?? 0) > STRIP_ENOUGH;
  const expanded = all && many;
  return (
    <>
      {inProject && inProject.length > 0 && (
        <section className="flex min-w-0 flex-col gap-2" aria-label={t("nav.images", locale)}>
          <ProjectSectionHeader
            title={t("nav.images", locale)}
            toggle={many ? {
              label: expanded ? t("images.showLess", locale) : tf("images.showAll", { count: inProject.length }, locale),
              expanded,
              onClick: () => setAll(!expanded),
            } : undefined}
            action={{ label: t("images.new", locale), onClick: () => actions.openImageComposer(projectIds[0]) }}
          />
          <ImageGrid images={inProject} onOpen={onOpen} layout={expanded ? "section" : "strip"} />
        </section>
      )}
      {viewer}
    </>
  );
}

/** The images of all the projects a custom view joins (new ones go in the first). */
export function ProjectImages({ projectIds }: { projectIds: readonly number[] }) {
  return <ImagesOf key={useStore().user?.id} projectIds={projectIds} />;
}
