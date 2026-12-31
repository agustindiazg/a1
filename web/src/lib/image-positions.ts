// Where images are on the Canvas, ahead of the list from GET /api/images: moves made here show at once, and other
// people's arrive live. Each new list replaces what was known before it was asked for.
import { api } from "./api.ts";
import type { BoardChange, BoardPosition, BoardResult, SavedImage } from "../../../shared/images.ts";

/** `projectId` is whose board it's a place on: in another one it means nothing. */
type Known = { position: BoardPosition; projectId: number | null; since: number };
/** Moves of an image on their way. Until they're answered, what arrives live waits in `heard`. */
type Flight = { count: number; base: Known | undefined; heard: Known[] };

let known: ReadonlyMap<number, Known> = new Map();
/** Goes up with every change and every request, to tell which came first. */
let clock = 0;
/** When the list on screen was asked for. */
let listed = 0;
const flights = new Map<number, Flight>();
const listeners = new Set<() => void>();
/** One request at a time, so they arrive in order. */
let lastRequest: Promise<unknown> = Promise.resolve();
/** Goes up when somebody signs out: what's still waiting was theirs. */
let session = 0;

function publish(next: ReadonlyMap<number, Known>): void {
  known = next;
  for (const listener of listeners) listener();
}

function show(places: readonly Known[]): void {
  const next = new Map(known);
  for (const place of places) next.set(place.position.id, place);
  publish(next);
}

function placesFrom({ projectId, positions }: BoardChange): Known[] {
  const since = ++clock;
  return positions.map((position) => ({ position, projectId, since }));
}

export function subscribePositions(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const knownPositions = () => known;

export function withPositions(images: readonly SavedImage[], positions: ReadonlyMap<number, Known>): SavedImage[] {
  return images.map((image) => {
    const place = positions.get(image.id);
    if (!place || place.projectId !== image.projectId) return image;
    const { x, y, z } = place.position;
    return { ...image, board: { x, y, z } };
  });
}

/** Call before asking for the images; pass what it returns to `imagesLoaded` with the answer. */
export const askingForImages = () => ++clock;

export function imagesLoaded(asked: number): void {
  listed = Math.max(listed, asked);
  const kept = [...known].filter(([id, { since }]) => since > asked || flights.has(id));
  if (kept.length < known.size) publish(new Map(kept));
}

/** An `image-board` event. */
export function positionsArrived(change: BoardChange): void {
  const places = placesFrom(change);
  for (const place of places) flights.get(place.position.id)?.heard.push(place);
  show(places.filter(({ position }) => !flights.has(position.id)));
}

/** Signed out: nothing known, or waiting to be sent, is for the next account. */
export function forgetPositions(): void {
  session++;
  flights.clear();
  lastRequest = Promise.resolve();
  publish(new Map());
}

const samePlace = (a: BoardPosition, b: BoardPosition) => a.x === b.x && a.y === b.y && a.z === b.z;

/** Where an image is after a request: `answer` is undefined if the server didn't move it. */
function placeAfter({ base, heard }: Flight, answer: Known | undefined): Known | undefined {
  // Without its own event among them, what was heard came before it.
  if (answer) {
    return heard.some(({ position }) => samePlace(position, answer.position)) ? heard.at(-1) : answer;
  }
  const last = heard.at(-1) ?? base;
  return last && last.since > listed ? last : undefined; // or the list has something newer
}

/** One request of an image was answered. Its place, unless there are others on their way. */
function landOne(id: number, answer: Known | undefined): Known | undefined | "flying" {
  const flight = flights.get(id);
  if (!flight) return answer;
  flight.count--;
  if (flight.count === 0) {
    flights.delete(id);
    return placeAfter(flight, answer);
  }
  if (answer) Object.assign(flight, { base: placeAfter(flight, answer), heard: [] });
  return "flying";
}

/** `sent`: when, in `clock`. */
function land(ids: readonly number[], answers: readonly Known[], sent: number): void {
  const answered = new Map(answers.map((place) => [place.position.id, place]));
  const next = new Map(known);
  for (const id of ids) {
    const landed = landOne(id, answered.get(id));
    if (landed === "flying") continue;
    if (landed) next.set(id, landed);
    else next.delete(id);
  }
  // Tidying also moves images this device didn't have. What it heard of them meanwhile, live or in a list, stays:
  // if that was from before tidying, tidying's own event is still to come.
  const asked = new Set(ids);
  for (const [id, place] of answered) {
    if (!asked.has(id) && !flights.has(id) && Math.max(listed, known.get(id)?.since ?? 0) <= sent) next.set(id, place);
  }
  publish(next);
}

function takeOff(ids: readonly number[]): void {
  for (const id of ids) {
    const flight = flights.get(id);
    if (flight) flight.count++;
    else flights.set(id, { count: 1, base: known.get(id), heard: [] });
  }
}

/** Null if the server didn't take it. */
function sendPositions(projectId: number | null, ids: readonly number[], request: () => Promise<BoardResult>): Promise<BoardResult | null> {
  const [mine, sent] = [session, clock];
  const nothing: BoardResult = { projectId, positions: [], previous: [] };
  const answer = lastRequest
    .then(() => (mine === session ? request() : nothing))
    .then(
      (result) => {
        if (mine !== session) return nothing;
        land(ids, placesFrom(result), sent);
        return result;
      },
      () => {
        if (mine !== session) return nothing;
        land(ids, [], sent);
        return null;
      },
    );
  lastRequest = answer;
  return answer;
}

type Move = { id: number; x: number; y: number; z?: number };

/** Moves images, showing it at once above `top`, the board's highest layer. If the server doesn't take it, they go back. */
export function moveImages(projectId: number | null, images: readonly Move[], top: number): Promise<BoardResult | null> {
  const ids = images.map((image) => image.id);
  takeOff(ids);
  show(placesFrom({ projectId, positions: images.map(({ z, ...image }, i) => ({ ...image, z: z ?? top + i + 1 })) }));
  return sendPositions(projectId, ids, () => api<BoardResult>("POST", "/api/image-board/move", { projectId, images }));
}

/** Lines up images of a board: `all` of them, or only some. */
export function tidyImages(projectId: number | null, ids: readonly number[], all: boolean): Promise<BoardResult | null> {
  takeOff(ids);
  return sendPositions(projectId, ids, () => api<BoardResult>("POST", "/api/image-board/arrange", { projectId, imageIds: all ? null : ids }));
}
