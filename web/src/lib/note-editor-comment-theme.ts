// How comments look in the note editor: the 💬 in the margin of a commented line, and of the line
// whose comment is being written. Comment mode's pointer and highlights are in styles.css
// (`.cm-comment-mode`), where they can depend on the device having hover.

import { EditorView } from "@codemirror/view";

// lucide "message-square-text" and "message-square-plus", as masks so they take the tint.
const svg = (paths: string) =>
  `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'/%3E${paths}%3C/svg%3E")`;
const textIcon = svg("%3Cpath d='M13 8H7'/%3E%3Cpath d='M17 12H7'/%3E");
const plusIcon = svg("%3Cpath d='M12 7v6'/%3E%3Cpath d='M9 10h6'/%3E");

const tint = "var(--app-tint, #2563eb)";

export const commentMarginTheme = EditorView.theme({
  ".cm-comment-line, .cm-commentable": { position: "relative" },
  // The 💬 sits in a strip that fills the margin up to the text and the line's whole height, so
  // the pointer never leaves the line on its way from the text to the icon.
  ".cm-comment-line::before, .cm-commentable::before": {
    content: '""',
    position: "absolute",
    left: "-36px",
    width: "36px",
    height: "1lh",
    cursor: "pointer",
    maskRepeat: "no-repeat",
    maskSize: "16px 16px",
    maskPosition: "10px 50%",
  },
  ".cm-comment-line::before": { backgroundColor: tint, opacity: "0.8", maskImage: textIcon },
  ".cm-comment-line:hover::before": { opacity: "1" },
  // A line without one shows a 💬 only while its comment is being written, and stands out.
  ".cm-commentable::before": { display: "none", maskImage: plusIcon },
  ".cm-commentable.cm-comment-pending::before": { display: "block", backgroundColor: tint },
  ".cm-comment-pending": { backgroundColor: `color-mix(in oklab, ${tint} 14%, transparent)`, borderRadius: "4px" },
  // On a phone the margin is narrower: the icon keeps a few pixels off the screen's edge.
  "@media (max-width: 767px)": { ".cm-comment-line::before, .cm-commentable::before": { left: "-18px", width: "18px", maskSize: "14px 14px", maskPosition: "3px 50%" } },
  ".cm-comment-composer": { whiteSpace: "normal", fontSize: "14px", lineHeight: "1.4", padding: "6px 0 10px" },
});
