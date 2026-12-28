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
  /** Saves a new comment and anchors it where the cursor was when writing started. */
  create: (body: string) => Promise<void>;
  /** Starts writing a comment for the cursor's line (remembering that line). */
  compose: () => void;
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

/** The panel's actions: writing a comment for the cursor's line, and moving comments between lines. */
function useCommentActions({ noteId, viewRef, anchorsChanged, showComments, isMobile, added, open, setFocused }: ActionContext) {
  const locale = useLocale();
  const [composing, setComposing] = useState(false);
  // One key per comment being written, so a save retried after a lost answer adds it once.
  const composeOpId = useRef<string | null>(null);

  function compose() {
    const view = viewRef.current;
    if (!view) return;
    const head = view.state.selection.main.head;
    const here = commentTargetAt(view.state, head);
    if (here.commentId !== null) return open(here.commentId);
    showComments(true);
    if (!here.canComment) return;
    view.dispatch(pendingAnchorSpec(head));
    composeOpId.current = crypto.randomUUID();
    setComposing(true);
  }

  function endCompose() {
    viewRef.current?.dispatch(pendingAnchorSpec(null));
    composeOpId.current = null;
    setComposing(false);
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

  const act: NoteCommentActions = {
    compose,
    cancelCompose: endCompose,
    async create(text) {
      const comment = await api<NoteComment>("POST", `/api/notes/${noteId}/comments`, { body: text, clientOpId: composeOpId.current });
      added(comment);
      const placed = anchor((view) => {
        const at = pendingAnchor(view.state);
        return at === null ? null : anchorCommentSpec(view.state, comment.id, at);
      });
      if (!placed) toast.info(t("noteComments.keptLoose", locale));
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

  return { act, composing };
}

/** A note's comments and what ties them to its editor: the 💬 lines, the cursor's line, and the panel's actions. */
export function useNoteComments({ noteId, body, viewRef, anchorsChanged, showComments, isMobile }: Wiring) {
  const locale = useLocale();
  const { comments, failed, added } = useNoteCommentList(noteId);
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

  const { act, composing } = useCommentActions({ noteId, viewRef, anchorsChanged, showComments, isMobile, added, open, setFocused });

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
      onCommentLine: () => latest.current.act.compose(),
      onTargetChange: setTarget,
      commentLabel: t("noteComments.open", locale),
    }),
    attached: (view: EditorView) => view.dispatch(knownCommentsSpec(knownComments.current)),
    /** The editor went away (another note, or a fresh load). */
    detached() {
      act.cancelCompose();
      setFocused(null);
    },
    panel: {
      noteId,
      groups,
      failed,
      target,
      composing,
      focused,
      act,
      onOpenChange(next: boolean) {
        if (!next) setFocused(null);
        showComments(next);
      },
    },
  };
}
