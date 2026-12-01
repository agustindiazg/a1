// Keeps an open note editor and the server in step: saves while you type (debounced), and when the
// note changes elsewhere (another person, an agent, a task completed in Today) merges that into what
// you're typing instead of overwriting either side.

import { api, ApiRequestError, UnauthorizedError } from "./api.ts";
import { isNetworkError } from "./offline.ts";
import { mergeText } from "../../../shared/text-merge.ts";
import type { Note } from "../../../shared/types.ts";

export type NoteSyncStatus = "saved" | "pending" | "saving" | "offline" | "error";

type NoteSyncIO = {
  /** The editor's current body, as stored (with task ids). */
  read: () => string;
  /** Puts a body into the editor (keeping the cursor where it can). */
  load: (body: string) => void;
  /** The note as the server last confirmed it (title, revision, who edited...). */
  saved: (note: Note) => void;
  status: (status: NoteSyncStatus) => void;
  /** Both sides changed the same lines: yours were kept, theirs are in the history. */
  conflict: () => void;
};

const SAVE_DELAY_MS = 700;

export class NoteSync {
  private readonly noteId: number;
  private readonly io: NoteSyncIO;
  /** The body both we and the server agree on (the last one saved or loaded). */
  private base: string;
  private revision: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private saving: Promise<void> | null = null;
  /** A newer revision was announced while a save was in flight. */
  private remoteRevision = 0;
  private closed = false;

  constructor(note: Note, io: NoteSyncIO) {
    this.noteId = note.id;
    this.io = io;
    this.base = note.body;
    this.revision = note.revision;
  }

  get currentRevision(): number {
    return this.revision;
  }

  /** The editor changed: save shortly. */
  edited(): void {
    if (this.closed) return;
    this.io.status("pending");
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.save(), SAVE_DELAY_MS);
  }

  /** Saves now if there's anything unsaved (leaving the page, blur). */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.save();
  }

  /** A `note` event: someone changed it. */
  async remoteChanged(revision: number): Promise<void> {
    if (this.closed || revision <= this.revision) return;
    this.remoteRevision = Math.max(this.remoteRevision, revision);
    if (this.saving) return; // handled when the save finishes
    await this.pullAndMerge();
  }

  /** After a metadata change (title, icon, project) the server answers with the whole note. */
  adopt(note: Note): void {
    if (note.revision <= this.revision) return;
    if (note.body === this.base) {
      this.revision = note.revision;
      this.io.saved(note);
    } else {
      void this.pullAndMerge();
    }
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private async save(): Promise<void> {
    if (this.saving) {
      await this.saving;
      return this.save();
    }
    const body = this.io.read();
    if (body === this.base) {
      if (this.remoteRevision > this.revision) await this.pullAndMerge();
      else this.io.status("saved");
      return;
    }
    this.io.status("saving");
    this.saving = (async () => {
      try {
        const note = await api<Note>("PATCH", `/api/notes/${this.noteId}`, { body, baseRevision: this.revision });
        this.accept(note, body);
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 409) {
          const current = (err.data as { note?: Note } | null)?.note;
          if (current) this.mergeIn(current);
          return;
        }
        if (err instanceof UnauthorizedError) return;
        this.io.status(isNetworkError(err) ? "offline" : "error");
        throw err;
      }
    })();
    try {
      await this.saving;
    } catch {
      return; // status already says why; the next edit or reconnect retries
    } finally {
      this.saving = null;
    }
    // Typed more while saving, or merged someone else's change: save that right away.
    if (this.io.read() !== this.base) {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      return this.save();
    }
    if (this.remoteRevision > this.revision) await this.pullAndMerge();
  }

  /** Our save went through. The server may have changed the body too (ids for new task lines). */
  private accept(note: Note, sent: string): void {
    this.revision = note.revision;
    this.base = note.body;
    if (note.body !== sent) {
      const current = this.io.read();
      // Lines typed while the save was in flight survive the server's rewrite.
      this.io.load(current === sent ? note.body : mergeText(sent, current, note.body).text);
    }
    this.io.saved(note);
    this.io.status(this.io.read() === this.base ? "saved" : "pending");
  }

  private async pullAndMerge(): Promise<void> {
    try {
      const note = await api<Note>("GET", `/api/notes/${this.noteId}`);
      if (note.revision > this.revision) this.mergeIn(note);
    } catch (err) {
      if (isNetworkError(err)) this.io.status("offline");
    }
  }

  /** Brings `theirs` in: unchanged editor → just show it; local edits → three-way merge and save. */
  private mergeIn(theirs: Note): void {
    const mine = this.io.read();
    const { text, conflicts } = mergeText(this.base, mine, theirs.body);
    this.base = theirs.body;
    this.revision = theirs.revision;
    this.remoteRevision = 0;
    if (text !== mine) this.io.load(text);
    this.io.saved(theirs);
    if (conflicts > 0) this.io.conflict();
    if (text !== theirs.body) this.edited();
    else this.io.status("saved");
  }
}
