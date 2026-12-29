// How comments look in the note editor: each commented line's pin in the right margin (the left one
// on a phone), the pin of the comment being written, and the text of the line whose comment is open
// (or under the pointer, in comment mode). Comment mode's pointer and when the ghost pin of a line
// shows are in styles.css (`.cm-comment-mode`), where they can depend on the device having hover.

import { EditorView } from "@codemirror/view";

const tint = "var(--app-tint, #2563eb)";

/** Where a pin sits: in the margin, centred on the line's first row (headings and wrapped lines too). */
const pinBox = {
  position: "absolute",
  right: "-40px",
  width: "26px",
  height: "26px",
  // Half the line's own height: pins keep the line's font, so `lh` is the row's.
  marginTop: "calc(0.5lh - 13px)",
  boxSizing: "border-box",
  // A drop whose corner points at the line.
  borderRadius: "50% 50% 50% 4px",
};

/** A line's text standing out: tinted, with a little room around it, on each row it wraps to. */
const textHighlight = (background: string) => ({
  backgroundColor: background,
  borderRadius: "4px",
  padding: "1px 3px",
  margin: "0 -3px",
  boxDecorationBreak: "clone",
  WebkitBoxDecorationBreak: "clone",
});

export const commentMarginTheme = EditorView.theme({
  ".cm-comment-line, .cm-commentable": { position: "relative" },
  ".cm-comment-pin": {
    ...pinBox,
    display: "grid",
    placeItems: "center",
    zIndex: "1",
    cursor: "pointer",
    userSelect: "none",
    color: "var(--pin-ink, #fff)",
    backgroundColor: "var(--pin)",
    border: "2px solid var(--comment-pin-rim, #fff)",
    boxShadow: "var(--comment-pin-shadow)",
    transition: "transform 0.12s, box-shadow 0.12s, opacity 0.12s",
  },
  // Initials from an attribute, so the line's text stays the line's.
  ".cm-comment-pin::before": { content: "attr(data-initials)", font: "700 10.5px/1 var(--font-sans, system-ui)", letterSpacing: "0.02em" },
  ".cm-comment-pin > img": { position: "absolute", inset: "0", width: "100%", height: "100%", objectFit: "cover", borderRadius: "inherit" },
  ".cm-comment-pin:hover": { transform: "scale(1.08)" },
  ".cm-comment-pin-open": { transform: "scale(1.05)", outline: `2px solid ${tint}`, outlineOffset: "1px" },
  ".cm-comment-pin-draft": { cursor: "default", pointerEvents: "none" },
  ".cm-comment-active": textHighlight("var(--app-accent-soft)"),
  ".cm-comment-hover": textHighlight(`color-mix(in oklab, ${tint} 7%, transparent)`),
  // Where a line's pin would go, shown in comment mode (see styles.css): a dashed drop with a +.
  ".cm-commentable::before": {
    ...pinBox,
    content: '""',
    display: "none",
    pointerEvents: "none",
    border: `1.5px dashed ${tint}`,
    background: [
      `linear-gradient(${tint}, ${tint}) center / 10px 1.5px no-repeat`,
      `linear-gradient(${tint}, ${tint}) center / 1.5px 10px no-repeat`,
      `color-mix(in oklab, ${tint} 6%, var(--app-surface, #fff))`,
    ].join(", "),
  },
  // On a phone the margin is narrow: a smaller pin, left of the text (the editor leaves room for it),
  // colour only, with a bigger area to tap.
  "@media (max-width: 767px)": {
    ".cm-comment-pin, .cm-commentable::before": { right: "auto", left: "-24px", width: "18px", height: "18px", marginTop: "calc(0.5lh - 9px)", borderWidth: "1.5px" },
    ".cm-comment-pin::before": { content: '""' },
    ".cm-comment-pin::after": { content: '""', position: "absolute", inset: "-5px" },
    ".cm-commentable::before": { backgroundSize: "8px 1.5px, 1.5px 8px, auto" },
  },
});
