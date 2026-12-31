import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type TouchEvent } from "react";
import { BoardGestures, HOLD_MS, type BoardActions } from "./board-gestures.ts";
import { boxOf, rectBetween, toBoard, touchedBy, zoomAt, type Box, type Point } from "./image-board.ts";
import { getState } from "./store.ts";
import { useBoardCamera, type BoardStage } from "./use-board-camera.ts";
import type { SavedImage } from "../../../shared/images.ts";

type Ids = ReadonlySet<number>;
/** Images off the board: `from` is the point of the board they're held by, `at` the pointer on screen. */
type Drag = { ids: Ids; from: Point; at: Point; by: Point };

type Input = {
  stage: BoardStage;
  projectId: number | null;
  images: readonly SavedImage[];
  selected: Ids;
  setSelected: (ids: Ids) => void;
  onOpen: (id: number) => void;
  onDrop: (ids: Ids, by: Point) => void;
};

const NOTHING: Ids = new Set();

function toggled(ids: Ids, id: number): Ids {
  const next = new Set(ids);
  if (!next.delete(id)) next.add(id);
  return next;
}

const imageAt = (target: EventTarget): number | null => {
  const tile = target instanceof Element ? target.closest<HTMLElement>("[data-image-id]") : null;
  return tile ? Number(tile.dataset["imageId"]) : null;
};

/** The board under fingers and the mouse: moving around, selecting, and dragging images. */
export function useBoardPointers({ stage, projectId, images, selected, setSelected, onOpen, onDrop }: Input) {
  // What's being dragged, for the pointer events between two renders.
  const held = useRef<Drag | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [marquee, setMarquee] = useState<Box | null>(null);
  const before = useRef(NOTHING); // what was selected as the marquee started
  const holding = useRef<ReturnType<typeof setTimeout>>(undefined);

  const carry = (next: Drag | null) => {
    held.current = next;
    setDrag(next);
  };
  const follow = () => {
    const now = held.current;
    if (!now) return;
    const at = toBoard(view.now(), now.at);
    carry({ ...now, by: { x: at.x - now.from.x, y: at.y - now.from.y } });
  };
  // The wheel moves the board under an image that's being held.
  const view = useBoardCamera(stage, { name: `${getState().user?.id}:${projectId}`, boxes: images.map(boxOf), onMoved: follow });

  const actions: BoardActions = {
    pan: (by) => view.move((camera) => ({ ...camera, x: camera.x + by.x, y: camera.y + by.y })),
    zoom: (factor, at) => view.move((camera) => zoomAt(camera, factor, at)),
    lift(imageId, at) {
      const ids = selected.has(imageId) ? selected : new Set([imageId]);
      setSelected(ids);
      carry({ ids, from: toBoard(view.now(), at), at, by: { x: 0, y: 0 } });
    },
    drag(at) {
      if (held.current) held.current = { ...held.current, at };
      follow();
    },
    drop() {
      const done = held.current;
      carry(null);
      if (done) onDrop(done.ids, done.by);
    },
    letGo: () => carry(null),
    marquee(from, to, adding) {
      if (!marquee) before.current = adding ? selected : NOTHING;
      setMarquee(rectBetween(from, to));
      const found = touchedBy(rectBetween(toBoard(view.now(), from), toBoard(view.now(), to)), images);
      setSelected(new Set([...before.current, ...found]));
    },
    marqueeEnd: () => setMarquee(null),
    open: onOpen,
    select(imageId, adding) {
      if (imageId === null) {
        if (!adding) setSelected(NOTHING);
      } else setSelected(adding ? toggled(selected, imageId) : new Set([imageId]));
    },
  };
  const [gestures] = useState(() => new BoardGestures());
  useLayoutEffect(() => gestures.use(actions));
  useEffect(() => () => clearTimeout(holding.current), []);

  const pointOf = (event: PointerEvent): Point => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  const up = (event: PointerEvent, cancelled: boolean) => {
    clearTimeout(holding.current);
    gestures.up(event.pointerId, { cancelled, time: event.timeStamp });
  };

  return {
    drag, marquee, view,
    handlers: (grabbing: boolean) => ({
      onPointerDown(event: PointerEvent) {
        if (event.button === 2) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const touch = event.pointerType === "touch";
        const { pointerId: id, button, shiftKey: adding } = event;
        gestures.down({ id, at: pointOf(event), touch, imageId: imageAt(event.target), adding, grabbing: grabbing || button === 1 });
        clearTimeout(holding.current);
        if (touch) holding.current = setTimeout(() => { if (gestures.hold(id) && "vibrate" in navigator) navigator.vibrate(8); }, HOLD_MS);
      },
      onPointerMove: (event: PointerEvent) => gestures.move(event.pointerId, pointOf(event)),
      onPointerUp: (event: PointerEvent) => up(event, false),
      onPointerCancel: (event: PointerEvent) => up(event, true),
      // Or the click that follows a tap lands on the viewer it opened, and closes it.
      onTouchEnd: (event: TouchEvent) => { if (event.cancelable) event.preventDefault(); },
    }),
  };
}
