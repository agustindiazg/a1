import { parseTextUrls, type TextUrl } from "../../../shared/note-lines.ts";
import type { SavedLink } from "../../../shared/types.ts";

export type NoteLinkGroups = {
  /** Saved with the note: pinned from its links panel, or a 🔗 line in it. */
  saved: SavedLink[];
  /** Addresses written in the text that aren't one of the note's saved links. */
  inText: TextUrl[];
  count: number;
};

/** What a note's links panel lists: its saved links, then the other addresses in its text. */
export function noteLinkGroups(noteId: number, links: readonly SavedLink[], body: string): NoteLinkGroups {
  const saved = links.filter((link) => link.pinnedNoteId === noteId || link.noteId === noteId);
  const savedUrls = new Set(saved.map((link) => link.url));
  const inText = parseTextUrls(body).filter((found) => !savedUrls.has(found.url));
  return { saved, inText, count: saved.length + inText.length };
}

/** A pasted address without "://" ("example.com/x", "localhost:3000") is meant as https (as in the Apple apps). */
export function normalizeLinkInput(input: string): string {
  const trimmed = input.trim();
  // "a.dev/?next=https://b.dev" has no scheme of its own: only a leading "name://" counts.
  if (!trimmed || /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}
