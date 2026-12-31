import { useMemo, useState } from "react";
import type { OnOpenImage } from "@/components/ImageColumns";
import { dropHandlers } from "@/components/ImageComposer";
import { ImageViewer } from "@/components/ImageViewer";
import { gallery } from "@/lib/images";
import type { SavedImage } from "../../../shared/images.ts";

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
  const onOpen: OnOpenImage = (currentId, among) => setOpened({ ids: among.map((image) => image.id), currentId });
  return { viewer, onOpen };
}
