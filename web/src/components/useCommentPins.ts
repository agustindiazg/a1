import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { EditorView } from "@codemirror/view";
import { tf, useLocale, type Locale } from "@/lib/i18n";
import { unfoldRunSpec, type CommentPin } from "@/lib/note-editor-comment-pins";
import { knownCommentsSpec, openCommentSpec } from "@/lib/note-editor-comments";
import { displayNameOf, profileOf, useStore } from "@/lib/store";
import { initials } from "@/lib/utils";
import { avatarUrl, type NoteComment } from "../../../shared/types.ts";

// Other people's pins keep a colour of their own, each dark enough for white initials; yours take
// the app's tint, with initials in the colour that reads on it (see --comment-pin-own-ink).
const PIN_COLORS = ["#0f766e", "#7c3aed", "#e11d48", "#0369a1", "#15803d", "#c2410c"];

/** Your pins take the tint; other people's a colour of their own. */
function pinColors(userId: number | null, me: number | null): Pick<CommentPin, "color" | "ink"> {
  if (userId !== null && userId === me)
    return { color: "var(--app-tint, #2563eb)", ink: "var(--comment-pin-own-ink, #fff)" };
  return { color: PIN_COLORS[(userId ?? 0) % PIN_COLORS.length] ?? "#0f766e", ink: "#fff" };
}

/** The pin of a comment written by `userId`: their initials (or photo), colour and the colour of its initials. */
export function pinFor(
  userId: number | null,
  me: number | null,
  locale: Locale,
  profile = profileOf(userId),
): CommentPin {
  const name = profile ? displayNameOf(profile.id) : displayNameOf(userId);
  return {
    initials: initials(name) || "?",
    ...pinColors(userId, me),
    photo: profile?.avatarVersion != null ? avatarUrl(profile.id, profile.avatarVersion) : null,
    label: tf("noteComments.pinLabel", { name }, locale),
  };
}

/** Each comment's pin, by id: who wrote it, kept up to date as profiles arrive (a name or photo shows on its pins). */
function useCommentPins(comments: NoteComment[] | null): ReadonlyMap<number, CommentPin> | null {
  const { user, users } = useStore();
  const locale = useLocale();
  return useMemo(() => {
    if (!comments) return null;
    const me = user?.id ?? null;
    const profile = (id: number | null) =>
      (id !== null && id === me ? user : id === null ? undefined : users.get(id)) ?? profileOf(id);
    return new Map(comments.map((c) => [c.id, pinFor(c.createdBy, me, locale, profile(c.createdBy))]));
  }, [comments, user, users, locale]);
}

// A click on these keeps the card open: the card itself, a pin (which opens its own), a menu or a dialog.
const KEEPS_OPEN = '[data-comment-float], .cm-comment-pin, .cm-comment-run, [role="menu"], [role="dialog"], [role="alertdialog"]';

/**
 * The comment whose card is open beside its pin, the one whose pin the pointer is over, and a count
 * bumped when the text moves, so the cards follow their lines. Esc or a click elsewhere closes the card.
 */
function useCommentCard(viewRef: RefObject<EditorView | null>) {
  const [openId, setOpenId] = useState<number | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const [layout, setLayout] = useState(0);
  const frame = useRef(0);

  useEffect(() => {
    if (openId === null) return;
    function shut() {
      viewRef.current?.dispatch(openCommentSpec(null));
      setOpenId(null);
    }
    // Before comment mode's own Esc (which leaves the mode): the card is on top.
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector('[role="menu"], [role="dialog"]'))
        return;
      // Editing it: Esc cancels the edit first.
      if (event.target instanceof Element && event.target.closest("[data-comment-float] textarea")) return;
      event.preventDefault();
      shut();
    }
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Element && event.target.closest(KEEPS_OPEN)) return;
      shut();
    }
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [openId, viewRef]);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  return {
    openId,
    hovered,
    layout,
    open: (id: number) => {
      viewRef.current?.dispatch(openCommentSpec(id));
      setOpenId(id);
      setHovered(null);
    },
    close: () => {
      viewRef.current?.dispatch(openCommentSpec(null));
      setOpenId(null);
    },
    hover: setHovered,
    /** The text moved or resized: once per frame, the cards measure their pins again. */
    relayout: () => {
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => setLayout((n) => n + 1));
    },
  };
}

/**
 * The folded run the pointer is over, open into its pins (by its first comment): it folds again a
 * moment after the pointer leaves the run (its capsule, which stays there unseen, and its pins).
 */
function useRunUnfolding(viewRef: RefObject<EditorView | null>) {
  const [run, setRun] = useState<number | null>(null);
  useEffect(() => {
    viewRef.current?.dispatch(unfoldRunSpec(run));
    if (run === null) return;
    let timer = 0;
    function onPointerMove(event: PointerEvent) {
      const inside = event.target instanceof Element && event.target.closest(`[data-comment-run="${run}"]`);
      if (inside) {
        window.clearTimeout(timer);
        timer = 0;
      } else if (!timer) {
        timer = window.setTimeout(() => setRun(null), 250);
      }
    }
    document.addEventListener("pointermove", onPointerMove);
    return () => {
      document.removeEventListener("pointermove", onPointerMove);
      window.clearTimeout(timer);
    };
  }, [run, viewRef]);
  return setRun;
}

/**
 * The comments' pins in the editor and the card open beside one. Only lines whose comment exists get
 * a pin (a deleted one keeps its id for undo); a comment that loses its line loses its card.
 */
export function useCommentPinning(
  viewRef: RefObject<EditorView | null>,
  comments: NoteComment[] | null,
  anchored: readonly { comment: NoteComment }[],
) {
  const pins = useCommentPins(comments);
  const known = useRef<ReadonlyMap<number, CommentPin>>(new Map());
  const card = useCommentCard(viewRef);
  const unfold = useRunUnfolding(viewRef);

  useEffect(() => {
    if (!pins) return;
    known.current = pins;
    viewRef.current?.dispatch(knownCommentsSpec(pins));
  }, [pins, viewRef]);

  const openGone = card.openId !== null && comments !== null && !anchored.some((a) => a.comment.id === card.openId);
  const { close } = card;
  useEffect(() => {
    if (openGone) close();
  }, [openGone, close]);

  return { card, known, unfold };
}
