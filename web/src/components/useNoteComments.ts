import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { EditorView } from "@codemirror/view";
import { toast } from "@/components/ui/toaster";
import { api } from "@/lib/api";
import { t, useLocale } from "@/lib/i18n";
import { noteCommentGroups } from "@/lib/note-comments";
import {
  anchorCommentSpec,
  commentLineOf,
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
  /** Starts writing a comment, under the line at `pos` (the cursor's by default), or opens the line's comment. */
  compose: (pos?: number) => void;
  /** Starts writing a comment in the panel, for the cursor's line when it can take one (loose otherwise). */
  composeInPanel: () => void;
  /** The comment being written in the panel will be saved without a line. */
  unanchorDraft: () => void;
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
};

type ActionContext = Pick<Wiring, "noteId" | "viewRef" | "anchorsChanged" | "showComments" | "isMobile"> & {
  added: (comment: NoteComment) => void;
  open: (id: number) => void;
  setFocused: (id: number | null) => void;
};

/**
 * The comment being written: its retry key (so a save retried after a lost answer adds it once),
 * whether its form is in the panel or under its line, and the text of the line it goes to (null: none).
 */
export type CommentDraft = { opId: string; inPanel: boolean; line: string | null };

/** Writing a comment, under a line or in the panel, and moving comments between lines. */
function useCommentActions({ noteId, viewRef, anchorsChanged, showComments, isMobile, added, open, setFocused }: ActionContext) {
  const locale = useLocale();
  const [draft, setDraft] = useState<CommentDraft | null>(null);

  function compose(pos?: number) {
    const view = viewRef.current;
    if (!view) return;
    const at = pos ?? view.state.selection.main.head;
    const here = commentTargetAt(view.state, at);
    if (here.commentId !== null) return open(here.commentId);
    // A line that can't take one (a task, a link): the panel says what can.
    if (!here.canComment) return showComments(true);
    // The form shows under the line; a phone's drawer would cover it.
    if (isMobile) showComments(false);
    view.dispatch(pendingAnchorSpec(view.state.doc.line(here.line).from));
    setDraft({ opId: crypto.randomUUID(), inPanel: false, line: here.text });
  }

  function composeInPanel() {
    const view = viewRef.current;
    const here = view ? commentTargetAt(view.state, view.state.selection.main.head) : null;
    const anchored = view && here?.canComment ? here : null;
    view?.dispatch(pendingAnchorSpec(anchored ? view.state.doc.line(anchored.line).from : null, false));
    setDraft({ opId: crypto.randomUUID(), inPanel: true, line: anchored?.text ?? null });
  }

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
    cancelCompose() {
      refocus();
      endCompose();
    },
    async create(text) {
      const comment = await api<NoteComment>("POST", `/api/notes/${noteId}/comments`, { body: text, clientOpId: draft?.opId });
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
    },
  };

  return { act, draft };
}

/** A note's comments and what ties them to its editor: the 💬 lines, the cursor's line, and the panel's actions. */
export function useNoteComments({ noteId, body, viewRef, anchorsChanged, showComments, isMobile }: Wiring) {
  const { comments, failed, added } = useNoteCommentList(noteId);
  // The editor shows this element under the line being commented; the form renders into it.
  const [composerHost] = useState(() => document.createElement("div"));
  const groups = useMemo(() => noteCommentGroups(comments ?? [], body), [comments, body]);
  const knownComments = useRef<ReadonlySet<number>>(new Set());
  const [target, setTarget] = useState<CommentTarget | null>(null);
  const [focused, setFocused] = useState<number | null>(null);

  // The editor marks only the lines whose comment exists (a deleted one keeps its id for undo).
  useEffect(() => {
    if (!comments) return;
    knownComments.current = new Set(comments.map((c) => c.id));
    viewRef.current?.dispatch(knownCommentsSpec(knownComments.current));
  }, [comments, viewRef]);

  function open(id: number) {
    setFocused(id);
    showComments(true);
  }

  const { act, draft } = useCommentActions({ noteId, viewRef, anchorsChanged, showComments, isMobile, added, open, setFocused });

  // The editor keeps the callbacks it was made with: this ref always reaches the current ones.
  const latest = useRef({ act, open });
  useEffect(() => {
    latest.current = { act, open };
  });

  return {
    count: groups.count,
    /** Options for a new editor; call `attached` once it exists. */
    editorOptions: (): CommentEditorOptions => ({
      onOpenComment: (id) => latest.current.open(id),
      onComposeAt: (pos) => latest.current.act.compose(pos),
      onCommentLine: () => latest.current.act.compose(),
      onTargetChange: setTarget,
      composerHost,
    }),
    attached: (view: EditorView) => view.dispatch(knownCommentsSpec(knownComments.current)),
    /** The editor went away (another note, or a fresh load). */
    detached() {
      act.cancelCompose();
      setFocused(null);
    },
    /** The form for the comment being written (keyed so each new one starts empty). */
    composer: { host: composerHost, opId: draft && !draft.inPanel ? draft.opId : null, onSave: act.create, onCancel: act.cancelCompose },
    panel: {
      noteId,
      groups,
      failed,
      target,
      draft: draft?.inPanel ? draft : null,
      focused,
      act,
      onOpenChange(next: boolean) {
        if (!next) setFocused(null);
        showComments(next);
      },
    },
  };
}
