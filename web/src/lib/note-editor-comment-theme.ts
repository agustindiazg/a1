// How comments look in the note editor: each commented line's pin in the right margin (the left one
// on a phone), the pin of the comment being written, and the line whose comment is open. Comment
// mode's pointer and the ghost pin of the line it would comment are in styles.css (`.cm-comment-mode`),
// where they can depend on the device having hover.

import { EditorView } from "@codemirror/view";

const tint = "var(--app-tint, #2563eb)";

/** Where a pin sits: in the margin, centred on the line's first row (headings included). */
const pinBox = {
  position: "absolute",
  right: "-36px",
  width: "24px",
  height: "24px",
  marginTop: "calc((1lh - 24px) / 2)",
  boxSizing: "border-box",
  // A drop whose corner points at the line.
  borderRadius: "50% 50% 50% 4px",
};

export const commentMarginTheme = EditorView.theme({
  ".cm-comment-line, .cm-commentable": { position: "relative" },
  ".cm-comment-pin": {
    ...pinBox,
    display: "grid",
    placeItems: "center",
    overflow: "hidden",
    zIndex: "1",
    cursor: "pointer",
    userSelect: "none",
    color: "#fff",
    backgroundColor: "var(--pin)",
    border: "2px solid var(--app-surface, #fff)",
    boxShadow: "0 1px 3px rgba(0, 0, 0, 0.2), 0 0 0 0.5px rgba(0, 0, 0, 0.06)",
    transition: "transform 0.12s, box-shadow 0.12s, opacity 0.12s",
  },
  ".cm-comment-pin::before": { content: "attr(data-initials)", font: "700 9.5px/1 var(--font-sans, system-ui)", letterSpacing: "0.02em" },
  ".cm-comment-pin > img": { position: "absolute", inset: "0", width: "100%", height: "100%", objectFit: "cover" },
  ".cm-comment-pin:hover, .cm-comment-pin-open": { transform: "scale(1.12)", boxShadow: "0 2px 8px rgba(0, 0, 0, 0.22)" },
  ".cm-comment-pin-open": { outline: `2px solid ${tint}`, outlineOffset: "1px" },
  ".cm-comment-pin-draft": { cursor: "default", pointerEvents: "none" },
  // The open comment's line, or the one being commented: its text, not the whole width.
  ".cm-comment-active": { backgroundColor: `color-mix(in oklab, ${tint} 14%, transparent)`, borderRadius: "4px", padding: "1px 0" },
  // Where a line's pin would go, shown in comment mode (see styles.css).
  ".cm-commentable::before": {
    ...pinBox,
    content: '"+"',
    display: "none",
    placeItems: "center",
    font: "500 15px/1 var(--font-sans, system-ui)",
    color: tint,
    backgroundColor: "var(--app-surface, #fff)",
    border: `1.5px dashed ${tint}`,
    pointerEvents: "none",
  },
  // On a phone the right margin is too narrow: a smaller pin, left of the text, colour only.
  "@media (max-width: 767px)": {
    ".cm-comment-pin, .cm-commentable::before": { right: "auto", left: "-17px", width: "15px", height: "15px", marginTop: "calc((1lh - 15px) / 2)", borderWidth: "1.5px" },
    ".cm-comment-pin::before, .cm-commentable::before": { fontSize: "0" },
  },
});
