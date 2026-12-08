// Virtual time for the model tests: one clock for the server and every simulated page, so a run is
// the same every time. Timers belong to a page and die with it (a reload).

type Timer = { id: number; owner: number; due: number; seq: number; run: () => void; every: number | null };

/** Lets every pending promise reaction run (the pages share this process's microtask queue). */
export const drain = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export class Clock {
  now = Date.UTC(2026, 11, 8, 15, 0, 0);
  private readonly timers = new Map<number, Timer>();
  private nextId = 1;

  set(owner: number, run: () => void, ms: number, every: number | null = null): number {
    const id = this.nextId++;
    this.timers.set(id, { id, owner, due: this.now + Math.max(0, ms), seq: id, run, every });
    return id;
  }

  clear(id: number): void {
    this.timers.delete(id);
  }

  /** Forgets every timer a page set (the page is gone). */
  dropOwner(owner: number): void {
    for (const [id, timer] of this.timers) if (timer.owner === owner) this.timers.delete(id);
  }

  /** Moves time forward by `ms`, running each timer that comes due, in order, and what it sets off. */
  async advance(ms: number): Promise<void> {
    const target = this.now + ms;
    await drain();
    for (let timer = this.nextDue(target); timer; timer = this.nextDue(target)) {
      this.now = Math.max(this.now, timer.due);
      if (timer.every === null) this.timers.delete(timer.id);
      else this.timers.set(timer.id, { ...timer, due: timer.due + Math.max(1, timer.every), seq: this.nextId++ });
      timer.run();
      await drain();
    }
    this.now = target;
  }

  private nextDue(target: number): Timer | undefined {
    let best: Timer | undefined;
    for (const timer of this.timers.values()) {
      if (timer.due > target) continue;
      if (!best || timer.due < best.due || (timer.due === best.due && timer.seq < best.seq)) best = timer;
    }
    return best;
  }
}
