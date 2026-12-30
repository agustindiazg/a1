// view_image answers carry a whole picture, several times over in memory while they're built and sent.
// Few are handled at a time, so a burst of them can't use up the server's memory.
import type { ServerResponse } from "node:http";

const MAX_AT_ONCE = 3;
const MAX_WAITING = 40;
const WAIT_MS = 20_000;
/** A reader this slow is cut off, so it can't keep a slot. */
const SEND_MS = 60_000;

let busy = 0;
const waiting: ((granted: boolean) => void)[] = [];

function release(): void {
  const next = waiting.shift();
  if (next) next(true); // the slot passes on
  else busy--;
}

function acquire(): Promise<boolean> {
  if (busy < MAX_AT_ONCE) {
    busy++;
    return Promise.resolve(true);
  }
  if (waiting.length >= MAX_WAITING) return Promise.resolve(false);
  return new Promise((resolve) => {
    const turn = (granted: boolean) => {
      clearTimeout(timer);
      resolve(granted);
    };
    const timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(turn), 1);
      resolve(false);
    }, WAIT_MS);
    waiting.push(turn);
  });
}

/** Waits for a turn and keeps it until `res` has been sent or dropped. False: too busy, or nobody is there anymore. */
export async function holdPictureSlot(res: ServerResponse): Promise<boolean> {
  if (!(await acquire())) return false;
  if (res.destroyed) {
    release();
    return false;
  }
  const cutOff = setTimeout(() => res.destroy(), SEND_MS);
  res.once("close", () => {
    clearTimeout(cutOff);
    release();
  });
  return true;
}
