import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { undo } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { toast } from "@/components/ui/toaster";
import { useCommentMode, useModeNotice, type CommentModeNotice, type CommentModeState } from "@/components/useCommentMode";
import { pinFor, useCommentPinning } from "@/components/useCommentPins";
import { api } from "@/lib/api";
import { t, tf, useLocale, type Locale } from "@/lib/i18n";
import { noteCommentGroups } from "@/lib/note-comments";
import {
  anchorCommentSpec,
  commentLineOf,
  commentModeSpec,
  commentTargetAt,
  detachCommentSpec,
  knownCommentsSpec,
  pendingAnchor,
  pendingAnchorSpec,
  type CommentEditorOptions,
  type CommentTarget,
} from "@/lib/note-editor-comments";
import { actions, useStore } from "@/lib/store";
import type { NoteComment } from "../../../shared/types.ts";

/** What the panel asks of the note view: everything that touches the note's text goes through it. */
export type NoteCommentActions = {
  /** Saves a new comment and anchors it to the line it's being written under. */
  create: (body: string) => Promise<void>;
  /** Starts writing a comment beside the line at `pos` (the cursor's by default), or opens the line's comment. */
  compose: (pos?: number) => void;
  /** Starts writing a comment in the panel, for the cursor's line when it can take one (loose otherwise). */
  composeInPanel: () => void;
  /** The comment being written in the panel will be saved without a line. */
  unanchorDraft: () => void;
  /** The text of the comment being written changed (an empty one moves to another line clicked). */
  typed: (text: string) => void;
  cancelCompose: () => void;
  attach: (id: number) => void;
  detach: (id: number) => void;
  reveal: (id: number) => void;
};

/** The open note's comments, refetched when any note's comments change or the connection comes back. */
function useNoteCommentList(noteId: number) {
  const { noteCommentRevision, status } = useStore();
  const [loaded, setLoaded] = useState<{ noteId: number; comments: NoteComment[] } | null>(null);
  // Which fetch failed: a newer one (another note, a change, a reconnect) clears it.
  const fetchKey = `${noteId}:${noteCommentRevision}:${status}`;
  const [failedKey, setFailedKey] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api<NoteComment[]>("GET", `/api/notes/${noteId}/comments`, undefined, { signal: controller.signal })
      .then((comments) => {
        if (!controller.signal.aborted) setLoaded({ noteId, comments });
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailedKey(fetchKey);
      });
    return () => controller.abort();
  }, [noteId, fetchKey]);

  const comments = loaded?.noteId === noteId ? loaded.comments : null;
  /** Shows a comment just saved before the refetch brings it. */
  function added(comment: NoteComment) {
    setLoaded((current) =>
      current?.noteId === noteId && !current.comments.some((c) => c.id === comment.id)
        ? { noteId, comments: [...current.comments, comment] }
        : current,
    );
  }
  return { comments, failed: failedKey === fetchKey, added };
}

type Wiring = {
  noteId: number;
  /** The note body as of the last pause in typing. */
  body: string;
  viewRef: RefObject<EditorView | null>;
  /** Which line carries which comment changed: save it like typing. */
  anchorsChanged: (view: EditorView) => void;
  showComments: (open: boolean) => void;
  isMobile: boolean;
  /** Whether the comments panel shows beside the text (not over it, as a drawer or an overlay). */
  docked: boolean;
};

type ActionContext = Pick<Wiring, "noteId" | "viewRef" | "anchorsChanged" | "showComments" | "isMobile"> & {
  added: (comment: NoteComment) => void;
  open: (id: number) => void;
  /** A new comment is being written: the open card steps aside. */
  closeCard: () => void;
  setFocused: (id: number | null) => void;
  mode: RefObject<CommentModeState>;
  notify: (kind: CommentModeNotice["kind"]) => void;
};

/**
 * The comment being written: its retry key (so a save retried after a lost answer adds it once),
 * whether its form is in the panel or under its line, and the text of the line it goes to (null: none).
 */
export type CommentDraft = { opId: string; inPanel: boolean; line: string | null };

/**
 * What's typed in the comment being written, and the nudge that asks for it to be finished: an empty
 * one can move or go, one with text is never dropped or moved silently.
 */
function useDraftText() {
  // Bumped to make the comment being written shake and ask to be saved or dropped first.
  const [nudge, setNudge] = useState(0);
  const text = useRef("");
  return {
    nudge,
    typed: (value: string) => {
      text.current = value;
    },
    reset: () => {
      text.current = "";
    },
    /** True, and it asks to be finished, when it has text. */
    holds: (): boolean => {
      if (!text.current.trim()) return false;
      setNudge((n) => n + 1);
      return true;
    },
  };
}

/** A line that can't take one (a task, a link, an empty line): say which can, in the mode's bar or once in a while. */
function useCantComment(mode: RefObject<CommentModeState>, notify: ActionContext["notify"]) {
  const locale = useLocale();
  const last = useRef(0);
  return () => {
    if (mode.current.on) return notify("notHere");
    if (Date.now() - last.current < 4000) return;
    last.current = Date.now();
    toast.info(t("noteComments.cantComment", locale));
  };
}

type ComposeContext = Pick<ActionContext, "viewRef" | "showComments" | "isMobile" | "open" | "closeCard"> & {
  draft: CommentDraft | null;
  setDraft: (draft: CommentDraft) => void;
  text: ReturnType<typeof useDraftText>;
  cantComment: () => void;
};

/** Starting a comment: under a line (or opening the line's comment), or in the panel. */
function useComposeActions({ viewRef, showComments, isMobile, open, closeCard, draft, setDraft, text, cantComment }: ComposeContext) {
  /** Whether the comment being written keeps its place: it's already on `line`, or has text. */
  function draftStays(view: EditorView, line: number): boolean {
    if (!draft) return false;
    const at = pendingAnchor(view.state);
    if (!draft.inPanel && at !== null && view.state.doc.lineAt(at).number === line) return true;
    return text.holds();
  }

  function compose(pos?: number) {
    const view = viewRef.current;
    if (!view) return;
    const here = commentTargetAt(view.state, pos ?? view.state.selection.main.head);
    if (here.commentId !== null) return open(here.commentId);
    if (!here.canComment) return cantComment();
    if (draftStays(view, here.line)) return;
    // The form shows beside the line; a phone's drawer would cover it.
    if (isMobile) showComments(false);
    closeCard();
    const from = view.state.doc.line(here.line).from;
    // A click also moves the cursor there, so arrows and Enter go on from that line.
    view.dispatch(pendingAnchorSpec(from), pos === undefined ? {} : { selection: { anchor: from } });
    text.reset();
    setDraft({ opId: crypto.randomUUID(), inPanel: false, line: here.text });
  }

  function composeInPanel() {
    const view = viewRef.current;
    const here = view ? commentTargetAt(view.state, view.state.selection.main.head) : null;
    const anchored = view && here?.canComment ? here : null;
    view?.dispatch(pendingAnchorSpec(anchored ? view.state.doc.line(anchored.line).from : null, false));
    text.reset();
    setDraft({ opId: crypto.randomUUID(), inPanel: true, line: anchored?.text ?? null });
  }

  return { compose, composeInPanel };
}

/** Writing a comment, under a line or in the panel, and moving comments between lines. */
function useCommentActions({ noteId, viewRef, anchorsChanged, showComments, isMobile, added, open, closeCard, setFocused, mode, notify }: ActionContext) {
  const locale = useLocale();
  const [draft, setDraft] = useState<CommentDraft | null>(null);
  const text = useDraftText();
  const cantComment = useCantComment(mode, notify);
  const { compose, composeInPanel } = useComposeActions({ viewRef, showComments, isMobile, open, closeCard, draft, setDraft, text, cantComment });

  function endCompose() {
    viewRef.current?.dispatch(pendingAnchorSpec(null));
    setDraft(null);
  }

  /** Applies `spec` to the editor, if there is one, and saves the new anchors. */
  function anchor(spec: (view: EditorView) => Parameters<EditorView["dispatch"]>[0] | null): boolean {
    const view = viewRef.current;
    const change = view ? spec(view) : null;
    if (!view || !change) return false;
    view.dispatch(change);
    anchorsChanged(view);
    return true;
  }

  /** Back to the text, where it was, after writing under a line (unless the editor is going away). */
  function refocus() {
    if (!draft?.inPanel && viewRef.current?.dom.isConnected) viewRef.current.focus();
  }

  const act: NoteCommentActions = {
    compose,
    composeInPanel,
    unanchorDraft() {
      viewRef.current?.dispatch(pendingAnchorSpec(null));
      setDraft((current) => current && { ...current, line: null });
    },
    typed: text.typed,
    cancelCompose() {
      refocus();
      endCompose();
    },
    async create(body) {
      const comment = await api<NoteComment>("POST", `/api/notes/${noteId}/comments`, { body, clientOpId: draft?.opId });
      added(comment);
      const placed = anchor((view) => {
        const at = pendingAnchor(view.state);
        return at === null ? null : anchorCommentSpec(view.state, comment.id, at);
      });
      // Meant for a line that changed meanwhile: say why it's loose.
      if (!placed && draft?.line != null) toast.info(t("noteComments.keptLoose", locale));
      refocus();
      endCompose();
      setFocused(comment.id);
      if (mode.current.on) notify("saved");
      actions.invalidateNoteComments();
    },
    attach: (id) => void anchor((view) => anchorCommentSpec(view.state, id, view.state.selection.main.head)),
    detach: (id) => void anchor((view) => detachCommentSpec(view.state, id)),
    reveal(id) {
      const view = viewRef.current;
      const line = view ? commentLineOf(view.state, id) : null;
      if (!view || line === null) return;
      if (isMobile) showComments(false);
      view.dispatch({ selection: { anchor: view.state.doc.line(line).from }, scrollIntoView: true });
      view.focus();
      open(id);
    },
  };

  /** Before leaving comment mode: an empty comment being written goes, one with text asks to be finished. */
  function releaseDraft(): boolean {
    if (!draft) return true;
    if (text.holds()) return false;
    act.cancelCompose();
    return true;
  }

  return { act, draft, nudge: text.nudge, releaseDraft };
}

/** The comment brought into view: it stands out for a moment, then reads like the others. */
function useFocusedComment() {
  const [focused, setFocused] = useState<number | null>(null);
  useEffect(() => {
    if (focused === null) return;
    const timer = setTimeout(() => setFocused(null), 2500);
    return () => clearTimeout(timer);
  }, [focused]);
  return [focused, setFocused] as const;
}

/** The form for the comment being written beside its line (keyed so each new one starts empty). */
function composerProps(draft: CommentDraft | null, nudge: number, act: NoteCommentActions) {
  const beside = draft && !draft.inPanel ? draft : null;
  return { opId: beside?.opId ?? null, line: beside?.line ?? null, nudge, onSave: act.create, onCancel: act.cancelCompose, onTextChange: act.typed };
}

/** "The comment lost its line", with Undo (which puts it back on it). */
function loosenedToast(view: EditorView | null, locale: Locale) {
  toast(t("noteComments.loosened", locale), {
    action: {
      label: t("common.undo", locale),
      onAction: () => {
        if (view?.dom.isConnected) undo(view);
      },
    },
  });
}

/** A note's comments and what ties them to its editor: the pinned lines, the cursor's line, and the panel's actions. */
export function useNoteComments({ noteId, body, viewRef, anchorsChanged, showComments, isMobile, docked }: Wiring) {
  const locale = useLocale();
  const me = useStore().user?.id ?? null;
  const { comments, failed, added } = useNoteCommentList(noteId);
  const groups = useMemo(() => noteCommentGroups(comments ?? [], body), [comments, body]);
  const { card, known: knownComments, unfold } = useCommentPinning(viewRef, comments, groups.anchored);
  const [target, setTarget] = useState<CommentTarget | null>(null);
  const [focused, setFocused] = useFocusedComment();

  /** Its card opens beside its pin; the panel, if open, shows it too. */
  function open(id: number) {
    card.open(id);
    setFocused(id);
  }

  const modeState = useRef<CommentModeState>({ on: false, touch: isMobile });
  const { notice, notify } = useModeNotice();
  const { act, draft, nudge, releaseDraft } = useCommentActions({
    noteId,
    viewRef,
    anchorsChanged,
    showComments,
    isMobile,
    added,
    open,
    closeCard: card.close,
    setFocused,
    mode: modeState,
    notify,
  });
  const composing = draft !== null;
  const mode = useCommentMode({ viewRef, docked, touch: isMobile, composing, showComments, releaseDraft });

  // The editor keeps the callbacks it was made with: these refs always reach the current ones.
  const latest = useRef({ act, open, card });
  useEffect(() => {
    latest.current = { act, open, card };
    modeState.current = { on: mode.on, touch: isMobile };
  });

  return {
    count: groups.count,
    /** Options for a new editor; call `attached` once it exists. */
    editorOptions: (): CommentEditorOptions => ({
      onOpenComment: (id) => latest.current.open(id),
      onPinHover: (id) => latest.current.card.hover(id),
      onRunHover: unfold,
      runLabel: (count) => tf("noteComments.runLabel", { count }, locale),
      onComposeAt: (pos) => latest.current.act.compose(pos),
      onCommentLine: () => latest.current.act.compose(),
      onTargetChange: setTarget,
      onCommentsLoosened: () => loosenedToast(viewRef.current, locale),
      onTypeInMode: () => notify("typing"),
      modeDescription: t("noteComments.modeDescription", locale),
      myPin: pinFor(me, me, locale),
      onLayout: () => latest.current.card.relayout(),
    }),
    attached: (view: EditorView) => view.dispatch(knownCommentsSpec(knownComments.current), commentModeSpec(modeState.current.on, modeState.current.touch)),
    /** The editor went away (another note, or a fresh load). */
    detached() {
      act.cancelCompose();
      card.close();
      setFocused(null);
      mode.reset();
    },
    /** Comment mode, for the header's toggle and the bar that says it's on (and what just happened). */
    mode: { on: mode.on, toggle: mode.toggle, exit: mode.exit, notice, composing },
    /** The cards beside the pins: the open comment, the pointer's preview, and the comment being written. */
    floats: { noteId, comments, anchored: groups.anchored, act, card: { ...card, open }, modeOn: mode.on, composer: composerProps(draft, nudge, act) },
    panel: {
      noteId,
      groups,
      failed,
      target,
      draft: draft?.inPanel ? draft : null,
      nudge,
      focused,
      act,
      modeOn: mode.on,
      enterMode: mode.enter,
      touch: isMobile,
      onOpenChange(next: boolean) {
        if (!next) setFocused(null);
        showComments(next);
      },
    },
  };
}
