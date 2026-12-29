import { useEffect, useRef, useState, type RefObject } from "react";
import type { EditorView } from "@codemirror/view";
import { commentModeSpec } from "@/lib/note-editor-comments";

/** What the comment mode bar says for a moment: a comment was saved, typing was ignored, a line can't take one. */
export type CommentModeNotice = { kind: "saved" | "typing" | "notHere"; at: number };

/** A notice for the bar that goes away after a moment (a newer one replaces it). */
export function useModeNotice() {
  const [notice, setNotice] = useState<CommentModeNotice | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2500);
    return () => clearTimeout(timer);
  }, [notice]);
  return { notice, notify: (kind: CommentModeNotice["kind"]) => setNotice({ kind, at: Date.now() }) };
}

/** Whether comment mode is on, and on a touch screen; kept where the editor's callbacks can read it. */
export type CommentModeState = { on: boolean; touch: boolean };

type Options = {
  viewRef: RefObject<EditorView | null>;
  /** Whether the comments panel shows beside the text (not over it, as a drawer or an overlay). */
  docked: boolean;
  touch: boolean;
  /** A comment is being written (its form takes Esc first). */
  composing: boolean;
  showComments: (open: boolean) => void;
  /** Leaving the mode with a comment being written: false when it has text, which asks to be saved first. */
  releaseDraft: () => boolean;
};

// A dialog, a menu, a comment's card or a panel over the text closes with Esc before the mode does.
const ABOVE = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-comment-float="card"], [data-note-comments="overlay"], [data-note-links="overlay"]';

/** Whether a key pressed in `target` is typing (a field, or the text outside comment mode). */
function typingIn(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest("input, textarea, select")) return true;
  return target.isContentEditable && !target.closest(".cm-comment-mode");
}

/**
 * Comment mode: the text is read-only, the pointer is a pin and a click on a line (Enter on the
 * cursor's) comments it. Turned on from the header, the panel or C (when not typing), off with Esc,
 * Done, C or the header again. The panel stays as it was, unless it would cover the text.
 */
export function useCommentMode({ viewRef, docked, touch, composing, showComments, releaseDraft }: Options) {
  const [on, setOn] = useState(false);
  const toggleRef = useRef(() => {});

  useEffect(() => {
    viewRef.current?.dispatch(commentModeSpec(on, touch));
  }, [on, touch, viewRef]);

  useEffect(() => {
    if (!on || composing) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector(ABOVE)) return;
      event.preventDefault();
      setOn(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [on, composing]);

  // C, like a design tool's comment tool: only when it wouldn't type a "c".
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== "c" || event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.defaultPrevented) return;
      if (typingIn(event.target) || document.querySelector(ABOVE)) return;
      event.preventDefault();
      toggleRef.current();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function enter() {
    setOn(true);
    if (!docked) showComments(false);
    // The keyboard goes to the text: arrows pick a line, Enter comments it.
    if (!touch) viewRef.current?.focus();
  }

  function exit() {
    if (releaseDraft()) setOn(false);
  }

  const toggle = () => (on ? exit() : enter());
  useEffect(() => {
    toggleRef.current = toggle;
  });

  return { on, enter, exit, toggle, reset: () => setOn(false) };
}
