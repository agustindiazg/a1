// view_image answers carry a whole picture, several times over in memory while they're built and sent.
// Few are handled at a time, so a burst of them can't use up the server's memory.

/** The part of a ServerResponse used here. */
type Reader = { readonly destroyed: boolean; destroy(): unknown; once(event: "close", done: () => void): unknown };

const MAX_AT_ONCE = 3;
const MAX_WAITING = 40;
const WAIT_MS = 45_000;
/** A reader this slow is cut off, so it can't keep a slot. Shorter than WAIT_MS: whoever waits gets a turn. */
const SEND_MS = 30_000;

let busy = 0;
const waiting: ((granted: boolean) => void)[] = [];

function release(): void {
  const next = waiting.shift();
  if (next)
    next(true); // the slot passes on
  else busy--;
}

function acquire(res: Reader): Promise<boolean> {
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
    const leave = () => {
      const place = waiting.indexOf(turn);
      if (place === -1) return; // already had its turn
      waiting.splice(place, 1);
      turn(false);
    };
    const timer = setTimeout(leave, WAIT_MS);
    waiting.push(turn);
    res.once("close", leave); // a reader who left doesn't take a place in the queue
  });
}

/**
 * Runs `work`, which builds and sends a picture on `res`, when its turn comes. The turn ends when both the work is done
 * and `res` is closed: a dropped connection doesn't stop a download from storage. False: too busy, or the reader
 * left while waiting, and nothing ran.
 */
export async function withPictureSlot(res: Reader, work: () => Promise<void>): Promise<boolean> {
  if (!(await acquire(res))) return false;
  const closed = new Promise<void>((resolve) => {
    if (res.destroyed) resolve();
    else res.once("close", resolve);
  });
  const cutOff = setTimeout(() => res.destroy(), SEND_MS);
  try {
    if (!res.destroyed) await work();
    await closed;
  } finally {
    clearTimeout(cutOff);
    release();
  }
  return true;
}
