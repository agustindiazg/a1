// What a finger or the mouse is doing on the Canvas. It gets pointers and says what they mean; ImageCanvas does it.
// One finger moves around, two zoom, and holding an image picks it up. The mouse drags images, or selects by dragging
// from an empty place; the space bar or the middle button moves around.
import type { Point } from "./image-board.ts";

export type PointerDown = {
  id: number;
  at: Point;
  touch: boolean;
  /** The image under it. */
  imageId: number | null;
  /** Adds to what's selected. */
  adding: boolean;
  /** The space bar or the middle button. */
  grabbing: boolean;
};

export type BoardActions = {
  pan(by: Point): void;
  zoom(factor: number, at: Point): void;
  /** An image (and those selected with it) comes off the board, from where it was held. */
  lift(imageId: number, at: Point): void;
  drag(to: Point): void;
  drop(): void;
  /** The system took the pointer away: the image goes back. */
  letGo(): void;
  marquee(from: Point, to: Point, adding: boolean): void;
  marqueeEnd(): void;
  open(imageId: number): void;
  select(imageId: number | null, adding: boolean): void;
};

type Gesture =
  | { kind: "idle" }
  | { kind: "waiting"; down: PointerDown }
  | { kind: "pan"; last: Point }
  | { kind: "pinch"; distance: number; middle: Point }
  | { kind: "drag" }
  | { kind: "marquee"; from: Point; adding: boolean };

export const HOLD_MS = 320;
const TOUCH_SLOP = 9;
const MOUSE_SLOP = 4;
const DOUBLE_CLICK_MS = 400;

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const pinchBetween = (a: Point, b: Point): Gesture => ({ kind: "pinch", distance: distance(a, b), middle: middle(a, b) });

export class BoardGestures {
  private readonly pointers = new Map<number, Point>();
  private gesture: Gesture = { kind: "idle" };
  private lastClick: { imageId: number; time: number } | null = null;
  private actions: BoardActions | null = null;

  /** What to do from now on: each render has its own. */
  use(actions: BoardActions): void {
    this.actions = actions;
  }

  down(down: PointerDown): void {
    this.pointers.set(down.id, down.at);
    const [first, second] = [...this.pointers.values()];
    if (first && second) {
      this.settle();
      this.gesture = pinchBetween(first, second);
      return;
    }
    this.gesture = down.grabbing ? { kind: "pan", last: down.at } : { kind: "waiting", down };
  }

  /** HOLD_MS after a finger went down. True if it picked an image up. */
  hold(id: number): boolean {
    if (this.gesture.kind !== "waiting") return false;
    const { down } = this.gesture;
    if (down.id !== id || !down.touch || down.imageId === null) return false;
    this.gesture = { kind: "drag" };
    this.actions?.lift(down.imageId, down.at);
    return true;
  }

  move(id: number, at: Point): void {
    if (!this.pointers.has(id)) return;
    this.pointers.set(id, at);
    if (this.gesture.kind === "waiting") this.start(this.gesture.down, at);
    this.follow(this.gesture, at);
  }

  up(id: number, { cancelled, time }: { cancelled: boolean; time: number }): void {
    if (!this.pointers.delete(id)) return;
    const { gesture } = this;
    const [left, other] = this.pointers.values();
    if (gesture.kind === "pinch" && left) {
      this.gesture = other ? pinchBetween(left, other) : { kind: "pan", last: left };
      return;
    }
    if (left) return;
    if (gesture.kind === "waiting" && !cancelled) this.tap(gesture.down, time);
    this.settle(cancelled);
  }

  /** It moved enough to be more than a tap. */
  private start(down: PointerDown, at: Point): void {
    if (distance(down.at, at) <= (down.touch ? TOUCH_SLOP : MOUSE_SLOP)) return;
    if (down.touch) this.gesture = { kind: "pan", last: down.at };
    else if (down.imageId === null) this.gesture = { kind: "marquee", from: down.at, adding: down.adding };
    else {
      this.gesture = { kind: "drag" };
      this.actions?.lift(down.imageId, down.at);
    }
  }

  private follow(gesture: Gesture, at: Point): void {
    switch (gesture.kind) {
      case "pan":
        this.actions?.pan({ x: at.x - gesture.last.x, y: at.y - gesture.last.y });
        gesture.last = at;
        return;
      case "pinch":
        this.pinch(gesture);
        return;
      case "drag":
        this.actions?.drag(at);
        return;
      case "marquee":
        this.actions?.marquee(gesture.from, at, gesture.adding);
        return;
      case "idle":
      case "waiting":
    }
  }

  private pinch(gesture: Extract<Gesture, { kind: "pinch" }>): void {
    const [first, second] = [...this.pointers.values()];
    if (!first || !second) return;
    const [apart, between] = [distance(first, second), middle(first, second)];
    this.actions?.pan({ x: between.x - gesture.middle.x, y: between.y - gesture.middle.y });
    if (gesture.distance > 0 && apart > 0) this.actions?.zoom(apart / gesture.distance, between);
    Object.assign(gesture, { distance: apart, middle: between });
  }

  private tap({ touch, imageId, adding }: PointerDown, time: number): void {
    const opens = imageId !== null && (touch || (this.isDoubleClick(imageId, time) && !adding));
    if (opens) this.actions?.open(imageId);
    else this.actions?.select(imageId, adding);
  }

  /** The third click in a row starts over. */
  private isDoubleClick(imageId: number, time: number): boolean {
    const last = this.lastClick;
    const again = last?.imageId === imageId && time - last.time < DOUBLE_CLICK_MS;
    this.lastClick = again ? null : { imageId, time };
    return again;
  }

  private settle(cancelled = false): void {
    if (this.gesture.kind === "drag") this.actions?.[cancelled ? "letGo" : "drop"]();
    if (this.gesture.kind === "marquee") this.actions?.marqueeEnd();
    this.gesture = { kind: "idle" };
  }
}
