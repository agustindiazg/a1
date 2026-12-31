import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious, CarouselViewport, createCarouselController } from "@ui-sdk/react/carousel";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { ChevronLeftIcon, ChevronRightIcon, ExternalLinkIcon, InfoIcon, XIcon } from "lucide-react";
import { ImagePanel } from "@/components/ImagePanel";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { t, tf, useLocale } from "@/lib/i18n";
import { imageFileUrl, imageThumbnailUrl } from "@/lib/images";
import { useIsMobile } from "@/lib/media";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { SavedImage } from "../../../shared/images.ts";

/** Always over black, whatever the theme. */
const control =
  "inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-white/12 p-0 text-white no-underline shadow-none outline-none hover:bg-white/22 focus-visible:ring-2 focus-visible:ring-white md:size-10 [&_svg]:size-5";
const arrow = cn(control, "absolute top-1/2 z-10 hidden -translate-y-1/2 aria-disabled:invisible md:inline-flex");

function Slide({ image, near }: { image: SavedImage; near: boolean }) {
  const locale = useLocale();
  const [loaded, setLoaded] = useState(false);
  return (
    <CarouselItem className="grid h-full grid-cols-1 grid-rows-1 place-items-center *:[grid-area:1/1] md:px-16">
      {/* Only the picture on screen and its neighbors load: a project can have hundreds. */}
      {near && (
        <>
          {/* The one the grid already has, in the same place until the whole one arrives. */}
          {image.hasThumbnail && !loaded && (
            <img
              src={imageThumbnailUrl(image)} alt="" draggable={false}
              className="h-full max-h-full w-full max-w-full object-contain" style={{ maxWidth: `min(100%, ${image.width}px)`, maxHeight: `min(100%, ${image.height}px)` }}
            />
          )}
          <img
            src={imageFileUrl(image)} alt={image.caption ?? t("images.untitled", locale)} width={image.width} height={image.height}
            draggable={false} onLoad={() => setLoaded(true)} className="h-auto max-h-full w-auto max-w-full object-contain text-sm text-white/70"
          />
        </>
      )}
    </CarouselItem>
  );
}

/** Always as tall, so the picture keeps its size from one to the next. A long note is whole in the panel. */
function Caption({ image, hidden }: { image: SavedImage; hidden: boolean }) {
  const { projects } = useStore();
  const locale = useLocale();
  const place = image.projectId === null ? t("images.private", locale) : projects.get(image.projectId)?.name;
  return (
    <div className={cn("mx-auto box-content h-15 max-w-2xl shrink-0 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-center", hidden && "invisible")}>
      {image.caption && <p className="line-clamp-2 text-sm break-words text-white">{image.caption}</p>}
      <p className="text-xs text-white/65">{place}</p>
    </div>
  );
}

function TopBar({ image, position, panel, onPanel }: { image: SavedImage; position: string; panel: boolean; onPanel: () => void }) {
  const locale = useLocale();
  return (
    <div className="flex shrink-0 items-center gap-2 px-3 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
      <p className="mr-auto pl-1 text-sm text-white/80 tabular-nums">{position}</p>
      {image.sourceUrl && (
        <a href={image.sourceUrl} target="_blank" rel="noopener noreferrer" className={control} aria-label={t("images.openSource", locale)} title={t("images.openSource", locale)}>
          <ExternalLinkIcon aria-hidden="true" />
        </a>
      )}
      <button type="button" onClick={onPanel} aria-expanded={panel} className={cn(control, panel && "bg-white text-black hover:bg-white/85")} aria-label={t("images.viewDetails", locale)} title={t("images.viewDetails", locale)}>
        <InfoIcon aria-hidden="true" />
      </button>
      <DialogClose className={control} aria-label={t("common.close", locale)} title={t("common.close", locale)}>
        <XIcon aria-hidden="true" />
      </DialogClose>
    </div>
  );
}

/** Over the picture, which stays put. Phones use a sheet instead. */
function FloatingPanel({ image }: { image: SavedImage }) {
  const locale = useLocale();
  return (
    <section
      aria-label={t("images.viewDetails", locale)}
      className="absolute top-0 right-3 z-20 flex max-h-[calc(100%-0.75rem)] w-80 flex-col gap-4 overflow-y-auto rounded-2xl border bg-background px-4 pt-4 pb-3 text-foreground shadow-2xl"
    >
      <ImagePanel key={image.id} image={image} />
    </section>
  );
}

/** Leaving a field saves it, which the browser doesn't always do when the field goes away. */
function leaveField() {
  if (isField(document.activeElement)) document.activeElement.blur();
}
const isField = (target: unknown): target is HTMLElement => target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;

/** Pictures one at a time over the whole screen: swipe, the arrow keys or the buttons go through them. */
export function ImageViewer({ images, current, onChange, onClose }: {
  images: SavedImage[];
  current: SavedImage;
  onChange: (id: number) => void;
  onClose: () => void;
}): ReactNode {
  const locale = useLocale();
  const [controller] = useState(createCarouselController);
  const isMobile = useIsMobile();
  const [panel, setPanel] = useState(false);
  const index = useMemo(() => images.findIndex((image) => image.id === current.id), [images, current.id]);

  /** The arrows work wherever the focus is, not only on the picture (which handles its own). */
  function onKeyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || isField(event.target)) return;
    if (event.key === "ArrowLeft") controller.previous();
    else if (event.key === "ArrowRight") controller.next();
    else return;
    event.preventDefault();
  }

  function togglePanel() {
    leaveField();
    setPanel(!panel);
  }

  /** Escape goes back one step at a time: out of the note, then the panel, then the viewer. */
  function dismiss(reason: string) {
    const typing = isField(document.activeElement);
    leaveField();
    if (reason !== "escape-key") onClose();
    else if (!typing && panel) setPanel(false);
    else if (!typing) onClose();
  }

  return (
    <>
      <Dialog open onOpenChange={(open, details) => { if (!open) dismiss(details.reason); }}>
        <DialogBackdrop className="bg-black" />
        <DialogContent
          onKeyDown={onKeyDown}
          className="m-0 h-dvh max-h-none w-screen max-w-none gap-0 overflow-hidden rounded-none border-0 bg-black p-0 text-white shadow-none"
        >
          <DialogTitle className="sr-only">{t("images.viewer", locale)}</DialogTitle>
          <TopBar image={current} position={tf("images.position", { n: index + 1, count: images.length }, locale)} panel={panel} onPanel={togglePanel} />
          <div className="relative flex min-h-0 flex-1 flex-col">
            <Carousel
              controller={controller} page={index + 1} aria-label={t("nav.images", locale)}
              onPageChange={(page) => {
                const next = images[page - 1];
                if (!next) return;
                leaveField();
                onChange(next.id);
              }}
              className="relative block min-h-0 max-w-none flex-1"
            >
              <CarouselPrevious className={cn(arrow, "left-3")} aria-label={t("images.previous", locale)}><ChevronLeftIcon aria-hidden="true" /></CarouselPrevious>
              <CarouselViewport className="h-full outline-none">
                <CarouselContent className="h-full gap-0">
                  {images.map((image, i) => <Slide key={image.id} image={image} near={Math.abs(i - index) <= 1} />)}
                </CarouselContent>
              </CarouselViewport>
              <CarouselNext className={cn(arrow, "right-3")} aria-label={t("images.next", locale)}><ChevronRightIcon aria-hidden="true" /></CarouselNext>
            </Carousel>
            <Caption image={current} hidden={panel && !isMobile} />
            {panel && !isMobile && <FloatingPanel image={current} />}
          </div>
        </DialogContent>
      </Dialog>
      {isMobile && (
        <ResponsiveSheet open={panel} onOpenChange={(open) => { if (!open) togglePanel(); }} title={t("images.viewDetails", locale)} initialFocus="content">
          {/* Closes on deleting: over the next picture, its details would pass for the deleted one's. */}
          <ImagePanel key={current.id} image={current} onDeleted={() => setPanel(false)} />
        </ResponsiveSheet>
      )}
    </>
  );
}
