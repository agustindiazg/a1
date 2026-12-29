// How comments look in the note editor: each commented line's pin in the right margin (the left one
// on a phone), zigzagging on consecutive lines and folded into a capsule from three on, the pin of the
// comment being written, and the text of the line whose comment is open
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
  // Every other pin of a run moves toward the text by its width, so pins on consecutive lines don't touch.
  ".cm-comment-pin.cm-comment-pin-step": { right: "-14px" },
  // A folded run: a capsule (a drop, like the pins) growing toward the text, with its authors' faces and how many.
  ".cm-comment-run": {
    position: "absolute",
    right: "-40px",
    height: "26px",
    marginTop: "calc(0.5lh - 13px)",
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    gap: "5px",
    padding: "0 8px 0 2px",
    borderRadius: "13px 13px 13px 4px",
    whiteSpace: "nowrap",
    zIndex: "1",
    cursor: "pointer",
    userSelect: "none",
    color: "var(--foreground)",
    backgroundColor: "var(--app-surface-elevated, #fff)",
    border: "1px solid var(--comment-border)",
    boxShadow: "var(--comment-pin-shadow)",
    transition: "transform 0.12s, opacity 0.12s",
  },
  ".cm-comment-run::after": { content: "attr(data-count)", font: "650 11.5px/1 var(--font-sans, system-ui)" },
  ".cm-comment-run:hover": { transform: "scale(1.04)" },
  // Open into its pins, it stays where it was, unseen and under them, so the pointer is still over the run.
  ".cm-comment-run-unfolded": { opacity: "0", zIndex: "0" },
  ".cm-comment-face": {
    position: "relative",
    display: "grid",
    placeItems: "center",
    width: "20px",
    height: "20px",
    boxSizing: "border-box",
    overflow: "hidden",
    borderRadius: "50%",
    color: "var(--pin-ink, #fff)",
    backgroundColor: "var(--pin)",
    border: "2px solid var(--app-surface-elevated, #fff)",
  },
  ".cm-comment-face + .cm-comment-face": { marginLeft: "-11px" },
  ".cm-comment-face::before": { content: "attr(data-initials)", font: "700 8px/1 var(--font-sans, system-ui)" },
  ".cm-comment-face > img": { position: "absolute", inset: "0", width: "100%", height: "100%", objectFit: "cover" },
  // The rail along a folded run's lines, from under its capsule to the middle of its last line.
  ".cm-comment-rail::after": {
    content: '""',
    position: "absolute",
    right: "-28px",
    top: "0",
    bottom: "0",
    width: "2px",
    borderRadius: "1px",
    pointerEvents: "none",
    backgroundColor: "var(--comment-border)",
  },
  ".cm-comment-rail-first::after": { top: "calc(0.5lh + 13px)" },
  ".cm-comment-rail-last::after": { bottom: "auto", height: "0.5lh" },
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
    ".cm-comment-pin, .cm-comment-pin.cm-comment-pin-step, .cm-commentable::before": { right: "auto", left: "-24px", width: "18px", height: "18px", marginTop: "calc(0.5lh - 9px)", borderWidth: "1.5px" },
    ".cm-comment-pin::before": { content: '""' },
    ".cm-comment-pin::after": { content: '""', position: "absolute", inset: "-5px" },
    ".cm-commentable::before": { backgroundSize: "8px 1.5px, 1.5px 8px, auto" },
    // A folded run: a pin-sized capsule with how many (no faces: there's no room).
    ".cm-comment-run": { right: "auto", left: "-26px", height: "20px", minWidth: "20px", marginTop: "calc(0.5lh - 10px)", padding: "0 5px", justifyContent: "center", borderRadius: "10px 10px 10px 3px" },
    ".cm-comment-run::after": { fontSize: "10.5px" },
    ".cm-comment-face": { display: "none" },
    ".cm-comment-rail::after": { right: "auto", left: "-16px" },
    ".cm-comment-rail-first::after": { top: "calc(0.5lh + 10px)" },
  },
});
