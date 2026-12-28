import { parseCommentAnchors } from "../../../shared/note-lines.ts";
import type { NoteComment } from "../../../shared/types.ts";

type AnchoredComment = { comment: NoteComment; line: number; label: string };

/** A note's comments as its panel lists them: those on a line in the order of the text, then the loose ones. */
export type NoteCommentGroups = { anchored: AnchoredComment[]; loose: NoteComment[]; count: number };

/**
 * What a commented line reads as in the panel: its text without Markdown markup ("## Deploy" →
 * "Deploy", "- Step one" → "Step one").
 */
export function anchorLabel(line: string): string {
  return line
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/, "")
    .replace(/[*_~`]+/g, "")
    .trim();
}

/** Splits comments by whether a line of `body` (the note as stored, with ids) carries their id. */
export function noteCommentGroups(comments: readonly NoteComment[], body: string): NoteCommentGroups {
  const lineOf = new Map(parseCommentAnchors(body).map((a) => [a.id, a]));
  const anchored: AnchoredComment[] = [];
  const loose: NoteComment[] = [];
  for (const comment of comments) {
    const anchor = lineOf.get(comment.id);
    if (anchor) anchored.push({ comment, line: anchor.index + 1, label: anchorLabel(anchor.text) });
    else loose.push(comment);
  }
  anchored.sort((a, b) => a.line - b.line);
  return { anchored, loose, count: comments.length };
}

/** The text a comment's copy button puts on the clipboard: a lone fenced block without its fences. */
export function copyableComment(body: string): string {
  return /^\s*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\s*\1\s*$/.exec(body)?.[2] ?? body;
}
