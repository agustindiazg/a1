import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { startCamera, zoomAt, type Box, type Camera, type Point } from "./image-board.ts";

/** The part of the page the board is on. */
export type BoardStage = {
  ref: RefObject<HTMLDivElement | null>;
  /** What's free of it, between the bars above and below. */
  room: () => Room;
};
type Room = { top: number; width: number; height: number };

/** A camera made for what's free of the board, where it is on screen. */
export function within(room: Room, camera: (screen: Room) => Camera): Camera {
  const made = camera(room);
  return { ...made, y: made.y + room.top };
}

/** Where each board was left, until the app closes. */
const left = new Map<string, Camera>();
const GLIDE_MS = 450;
/** What a wheel's "line" is worth, for mice that count in lines. */
const LINE = 16;

const wheelBy = (event: WheelEvent): Point => {
  const unit = event.deltaMode === 0 ? 1 : LINE;
  // Shift turns a mouse's only wheel sideways, where the system doesn't do it already.
  const sideways = event.shiftKey && event.deltaX === 0;
  return { x: (sideways ? event.deltaY : event.deltaX) * unit, y: (sideways ? 0 : event.deltaY) * unit };
};

/** What a board's screen shows, moved with the wheel or a trackpad too. `onMoved` runs after each of those. */
export function useBoardCamera({ ref: stage, room }: BoardStage, { name, boxes, onMoved }: { name: string; boxes: readonly Box[]; onMoved: () => void }) {
  const [camera, setCamera] = useState<Camera>(() => left.get(name) ?? { x: 0, y: 0, zoom: 1 });
  const current = useRef(camera);
  const [gliding, setGliding] = useState(false);
  const glideEnd = useRef<ReturnType<typeof setTimeout>>(undefined);

  /** `glide`: animated, for a jump instead of something that follows a finger. */
  const move = useCallback((change: (camera: Camera) => Camera, glide = false) => {
    current.current = change(current.current);
    left.set(name, current.current);
    setCamera(current.current);
    clearTimeout(glideEnd.current);
    setGliding(glide);
    if (glide) glideEnd.current = setTimeout(() => setGliding(false), GLIDE_MS);
  }, [name]);

  const opening = useRef(boxes);
  useLayoutEffect(() => {
    if (!left.has(name)) move(() => within(room(), (screen) => startCamera(opening.current, screen)));
  }, [room, name, move]);

  const moved = useRef(onMoved);
  useEffect(() => { moved.current = onMoved; });
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault(); // or the page scrolls, or zooms
      const by = wheelBy(event);
      const { left: x, top: y } = element.getBoundingClientRect();
      const pinching = event.ctrlKey || event.metaKey;
      const factor = Math.exp(-Math.max(-40, Math.min(40, event.deltaY * (event.deltaMode === 0 ? 1 : LINE))) * 0.01);
      move((old) => pinching ? zoomAt(old, factor, { x: event.clientX - x, y: event.clientY - y }) : { ...old, x: old.x - by.x, y: old.y - by.y });
      moved.current();
    };
    element.addEventListener("wheel", onWheel, { passive: false }); // React's own can't stop the page
    return () => element.removeEventListener("wheel", onWheel);
  }, [stage, move]);

  return { camera, gliding, move, now: useCallback(() => current.current, []) };
}
