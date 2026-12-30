import { EntityTags } from "@/components/TagField";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuItemIcon,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "@ui-sdk/react/menu";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ClipboardCopyIcon,
  DownloadIcon,
  EllipsisIcon,
  FolderInputIcon,
  LockIcon,
  MoreHorizontalIcon,
  PanelLeftOpenIcon,
  Trash2Icon,
} from "lucide-react";
import type { EditorView } from "@codemirror/view";
import { buttonVariants } from "@/components/ui/button";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { NoteIcon } from "@/components/NoteList";
import { NoteLinksButton, NoteLinksPanel } from "@/components/NoteLinksPanel";
import { CommentModeBar, CommentModeButton } from "@/components/CommentModeControls";
import { NoteCommentFloats } from "@/components/NoteCommentFloats";
import { NoteCommentsButton, NoteCommentsPanel } from "@/components/NoteCommentsPanel";
import { NoteSideColumn, useSideMode } from "@/components/NoteSidePanel";
import { useNoteComments } from "@/components/useNoteComments";
import { useVisibleLinks } from "@/components/LinksView";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { api, ApiRequestError } from "@/lib/api";
import { formatRelativeTime } from "@/lib/dates";
import { t, tf, useLocale } from "@/lib/i18n";
import { createNoteEditor, type NoteLinkTarget } from "@/lib/note-editor";
import { loadNoteBody, serializeNote } from "@/lib/note-line-markers";
import { noteLinkGroups } from "@/lib/note-links";
import { NoteSync, type NoteSyncStatus } from "@/lib/note-sync";
import { useCanSplitDetail, useIsMobile } from "@/lib/media";
import { storageGet, storageSet } from "@/lib/storage";
import { actions, displayNameOf, getState, prefsOf, useStore } from "@/lib/store";
import { toggleSidebarKeepingFocus, useSidebarCollapsed } from "@/lib/sidebar";
import { cn } from "@/lib/utils";
import type { Note, NoteMeta } from "../../../shared/types.ts";

/** Which panels desktop keeps open beside notes: "open" (links, as it was first stored), "comments", "both" or "". */
const PANELS_KEY = "noteLinksPanel";

type NotePanels = { links: boolean; comments: boolean };
const NO_PANELS: NotePanels = { links: false, comments: false };

function storedPanels(): NotePanels {
  const stored = storageGet(PANELS_KEY);
  return { links: stored === "open" || stored === "both", comments: stored === "comments" || stored === "both" };
}

function panelsValue({ links, comments }: NotePanels): string {
  if (links) return comments ? "both" : "open";
  return comments ? "comments" : "";
}

const STATUS_KEYS = { saved: "notes.saved", pending: "notes.pending", saving: "notes.saving", offline: "notes.offline", error: "notes.saveError" } as const;

function openLink(target: NoteLinkTarget): void {
  if (target.kind === "note") return actions.openNote(target.id);
  if (target.kind === "url") {
    window.open(target.url, "_blank", "noopener,noreferrer");
    return;
  }
  const task = getState().tasks.get(target.id);
  if (!task) return;
  actions.selectProject(task.projectId);
  actions.selectTask(task.id);
}

function downloadMarkdown(note: Pick<Note, "title" | "body">): void {
  const blob = new Blob([`# ${note.title}\n\n${note.body}`], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${note.title.replace(/[\\/:*?"<>|]+/g, "-").trim() || "note"}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** One note: its title, where it lives, and the Markdown editor, saved as you type. */
export function NoteView({ noteId }: { noteId: number }) {
  const { notes, projects, user } = useStore();
  const locale = useLocale();
  const sidebarCollapsed = useSidebarCollapsed();
  const meta = notes.get(noteId);
  const [loaded, setLoaded] = useState<Note | null>(null);
  const [missing, setMissing] = useState(false);
  const [status, setStatus] = useState<NoteSyncStatus>("saved");
  const [title, setTitle] = useState(meta?.title ?? "");
  const editorHost = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const syncRef = useRef<NoteSync | null>(null);
  const { links, failed: linksFailed } = useVisibleLinks();
  // The text as of the last pause in typing: the links panel lists the addresses in it.
  const [body, setBody] = useState("");
  const bodyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Desktop remembers which panels were open (links, comments or both); on a phone each is a drawer opened on demand.
  // Only where it docks beside the text: restored as an overlay, it would cover every note opened.
  const canDock = useCanSplitDetail(sidebarCollapsed);
  const isMobile = useIsMobile();
  const [panels, setPanels] = useState<NotePanels>(() => (canDock ? storedPanels() : NO_PANELS));
  const linkGroups = useMemo(() => noteLinkGroups(noteId, links ?? [], body), [noteId, links, body]);
  function setShownPanels(next: NotePanels) {
    setPanels(next);
    if (canDock) storageSet(PANELS_KEY, panelsValue(next));
  }
  // A phone shows one drawer at a time; beside the text both can be open.
  const showPanel = (kind: keyof NotePanels, open: boolean) => setShownPanels({ ...(isMobile ? NO_PANELS : panels), [kind]: open });
  const showLinks = (open: boolean) => showPanel("links", open);
  const showComments = (open: boolean) => showPanel("comments", open);

  /** A change to which line carries which comment: saved like typing. */
  function anchorsChanged(view: EditorView) {
    syncRef.current?.edited();
    setBody(serializeNote(view.state));
  }
  const docked = useSideMode() === "split";
  const comments = useNoteComments({ noteId, body, viewRef, anchorsChanged, showComments, isMobile, docked });

  useEffect(() => {
    let cancelled = false;
    api<Note>("GET", `/api/notes/${noteId}`)
      .then((note) => !cancelled && setLoaded(note))
      .catch((err) => {
        if (!cancelled && err instanceof ApiRequestError && err.status === 404) setMissing(true);
      });
    return () => {
      cancelled = true;
    };
  }, [noteId]);

  // Keep the title field in step with changes made elsewhere, unless it's being edited.
  useEffect(() => {
    if (meta && document.activeElement?.id !== `note-title-${noteId}`) setTitle(meta.title);
  }, [meta?.title, noteId]); // intentionally not on `meta`: only a title change should touch the field

  useEffect(() => {
    if (!loaded || !editorHost.current) return;
    setBody(loaded.body);
    const view = createNoteEditor({
      parent: editorHost.current,
      body: loaded.body,
      placeholder: t("notes.placeholder", locale),
      editable: true,
      onChange: () => {
        syncRef.current?.edited();
        if (bodyTimer.current) clearTimeout(bodyTimer.current);
        bodyTimer.current = setTimeout(() => setBody(serializeNote(view.state)), 400);
      },
      onOpenLink: openLink,
      ...comments.editorOptions(),
    });
    comments.attached(view);
    const sync = new NoteSync(loaded, {
      read: () => serializeNote(view.state),
      load: (next) => {
        loadNoteBody(view, next);
        setBody(next);
      },
      saved: () => {},
      status: setStatus,
      conflict: () => toast.info(t("notes.conflict", locale)),
    });
    viewRef.current = view;
    syncRef.current = sync;
    const flush = () => void sync.flush();
    window.addEventListener("pagehide", flush);
    window.addEventListener("online", flush);
    const onVisibility = () => document.visibilityState === "hidden" && flush();
    document.addEventListener("visibilitychange", onVisibility);
    // Not while the title is being edited: that blur can lose the title, or send the typing into the body.
    if (!loaded.body && document.activeElement?.id !== `note-title-${noteId}`) view.focus();
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("online", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      if (bodyTimer.current) clearTimeout(bodyTimer.current);
      void sync.flush().finally(() => sync.close());
      view.destroy();
      viewRef.current = null;
      syncRef.current = null;
      comments.detached();
    };
  }, [loaded, noteId]); // intentionally not on `locale`: the editor is rebuilt only for another note or a fresh load

  // A newer revision (a live event, or the snapshot after reconnecting): bring it into the editor.
  const knownRevision = meta?.revision ?? 0;
  useEffect(() => {
    const sync = syncRef.current;
    if (sync && knownRevision > sync.currentRevision) void sync.remoteChanged(knownRevision);
  }, [knownRevision]);

  async function saveMeta(patch: { title?: string; projectId?: number | null }) {
    const saved = await actions.updateNoteMeta(noteId, patch);
    if (saved) syncRef.current?.adopt(saved);
  }

  function commitTitle() {
    const next = title.trim();
    if (!meta || !next) return setTitle(meta?.title ?? "");
    if (next !== meta.title) void saveMeta({ title: next });
  }

  if (missing) {
    return (
      <div className="mx-auto flex w-full max-w-[760px] flex-col items-center gap-4 px-4 py-12 text-center">
        <p className="text-muted-foreground">{t("notes.notFound", locale)}</p>
        <Button variant="outline" onClick={() => actions.selectView("notes")}>
          {t("nav.notes", locale)}
        </Button>
      </div>
    );
  }

  const shown: NoteMeta | Note | null = meta ?? loaded;
  const project = shown?.projectId != null ? projects.get(shown.projectId) : undefined;
  const editor = shown?.updatedBy ?? null;
  const editedLine = shown
    ? shown.updatedVia
      ? tf("notes.editedVia", { name: displayNameOf(editor), via: shown.updatedVia, when: formatRelativeTime(shown.updatedAt, locale) }, locale)
      : tf("notes.editedBy", { name: editor === user?.id ? t("notes.you", locale) : displayNameOf(editor), when: formatRelativeTime(shown.updatedAt, locale) }, locale)
    : "";
  const moveTargets = [...projects.values()].filter((p) => !prefsOf(p.id).archived);

  const menuItems = (
    <>
      <MenuSub>
        <MenuSubTrigger>
          <MenuItemIcon>
            <FolderInputIcon />
          </MenuItemIcon>
          {t("notes.moveTo", locale)}
        </MenuSubTrigger>
        <MenuSubContent>
          <MenuRadioGroup
            name="note-place"
            value={shown?.projectId == null ? "private" : String(shown.projectId)}
            onValueChange={(value) => void saveMeta({ projectId: value === "private" ? null : Number(value) })}
          >
            <MenuRadioItem value="private" closeOnSelect>
              <MenuItemIndicator />
              {t("notes.private", locale)}
            </MenuRadioItem>
            <MenuSeparator />
            {moveTargets.map((p) => (
              <MenuRadioItem key={p.id} value={String(p.id)} closeOnSelect>
                <MenuItemIndicator />
                {p.name}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuSubContent>
      </MenuSub>
      <MenuItem value="copy">
        <MenuItemIcon>
          <ClipboardCopyIcon />
        </MenuItemIcon>
        {t("notes.copyMarkdown", locale)}
      </MenuItem>
      <MenuItem value="download">
        <MenuItemIcon>
          <DownloadIcon />
        </MenuItemIcon>
        {t("notes.download", locale)}
      </MenuItem>
      <MenuSeparator />
      <MenuItem value="delete" className="text-destructive">
        <MenuItemIcon>
          <Trash2Icon />
        </MenuItemIcon>
        {t("notes.delete", locale)}
      </MenuItem>
    </>
  );

  function runAction(value: string) {
    const view = viewRef.current;
    const text = view ? serializeNote(view.state) : loaded?.body ?? "";
    const plain = text.replace(/ \^[tc]\d+(?=\s*$)/gm, "");
    if (value === "copy") {
      void navigator.clipboard.writeText(`# ${shown?.title ?? ""}\n\n${plain}`).then(() => toast.success(t("notes.copied", locale)));
    } else if (value === "download") {
      downloadMarkdown({ title: shown?.title ?? "note", body: plain });
    } else if (value === "delete") {
      void syncRef.current?.flush().finally(() => void actions.deleteNote(noteId));
    }
  }

  return (
    <div className="flex w-full items-start">
      <div ref={column} className="task-view relative mx-auto flex min-h-dvh w-full min-w-0 max-w-[820px] flex-col gap-3 px-4 pt-0 pb-6 md:px-8 md:py-8">
        <div className="ios-mobile-topbar flex items-center justify-between gap-3 md:hidden">
          <button type="button" onClick={() => actions.selectView("notes")} className="ios-glass-pill liquid-glass">
            <ChevronLeftIcon aria-hidden="true" className="size-5 stroke-[2.15]" />
            <span>{t("nav.notes", locale)}</span>
          </button>
          <div className="ios-glass-cluster liquid-glass">
            <NoteCommentsButton glass count={comments.count} open={panels.comments} onToggle={() => showComments(!panels.comments)} />
            <NoteLinksButton glass count={linkGroups.count} open={panels.links} onToggle={() => showLinks(!panels.links)} />
            <Menu presentation="auto" onAction={(value) => runAction(String(value))}>
              <MenuTrigger aria-label={t("notes.options", locale)} className="ios-glass-icon-btn">
                <EllipsisIcon aria-hidden="true" />
              </MenuTrigger>
              <MenuContent align="end" collisionPadding={8}>
                {menuItems}
              </MenuContent>
            </Menu>
          </div>
        </div>

        <header className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            {sidebarCollapsed && (
              <Button
                variant="ghost"
                size="icon"
                data-sidebar-toggle="expand"
                aria-label={t("sidebar.show", locale)}
                onClick={toggleSidebarKeepingFocus}
                className="-ml-2 hidden md:inline-flex"
              >
                <PanelLeftOpenIcon />
              </Button>
            )}
            <button
              type="button"
              onClick={() => (project ? actions.selectProject(project.id) : actions.selectView("notes"))}
              className="inline-flex min-w-0 items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
            >
              {project ? (
                <>
                  {(project.icon || project.color) && <ProjectGlyph project={project} size="sm" fallback={null} />}
                  <span className="truncate">{project.name}</span>
                </>
              ) : (
                <>
                  <LockIcon aria-hidden="true" className="size-3.5" />
                  <span>{t("notes.private", locale)}</span>
                </>
              )}
              <ChevronRightIcon aria-hidden="true" className="size-3.5 opacity-60" />
            </button>
            <span className="ml-auto hidden text-xs text-muted-foreground md:inline" aria-live="polite">
              {t(STATUS_KEYS[status], locale)}
            </span>
            <CommentModeButton on={comments.mode.on} onToggle={comments.mode.toggle} className="hidden md:inline-flex" />
            <NoteCommentsButton
              count={comments.count}
              open={panels.comments}
              onToggle={() => showComments(!panels.comments)}
              className="hidden md:inline-flex"
            />
            <NoteLinksButton count={linkGroups.count} open={panels.links} onToggle={() => showLinks(!panels.links)} className="hidden md:inline-flex" />
            <Menu presentation="auto" onAction={(value) => runAction(String(value))}>
              <MenuTrigger aria-label={t("notes.options", locale)} className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "hidden md:inline-flex")}>
                <MoreHorizontalIcon />
              </MenuTrigger>
              <MenuContent align="end" collisionPadding={8}>
                {menuItems}
              </MenuContent>
            </Menu>
          </div>

          <div className="flex items-start gap-2">
            {shown?.icon && <NoteIcon note={shown} className="pt-1 text-2xl" />}
            <input
              id={`note-title-${noteId}`}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitTitle();
                  viewRef.current?.focus();
                } else if (e.key === "Escape") {
                  setTitle(meta?.title ?? "");
                  e.currentTarget.blur();
                }
              }}
              maxLength={200}
              placeholder={t("notes.untitled", locale)}
              aria-label={t("notes.untitled", locale)}
              className="min-w-0 flex-1 bg-transparent text-2xl leading-tight font-semibold tracking-[-0.03em] outline-none placeholder:text-muted-foreground/50 md:text-2xl md:font-semibold md:tracking-[-0.025em]"
            />
          </div>
          {shown && (
            <p className="text-xs text-muted-foreground">
              {editedLine}
              <span className="md:hidden"> · {t(STATUS_KEYS[status], locale)}</span>
            </p>
          )}
          {shown && <div className="flex flex-wrap items-center gap-2"><EntityTags variant="header" entity="notes" id={noteId} tags={shown.tags} projectId={shown.projectId} /></div>}
        </header>

        {/* On a phone the comments' pins sit left of the text: it leaves them room. */}
        <div ref={editorHost} className={cn("note-editor min-h-[40vh] max-md:pl-3", !loaded && "animate-pulse rounded-lg bg-muted/40")} />
        <CommentModeBar
          on={comments.mode.on}
          touch={isMobile}
          notice={comments.mode.notice}
          // While a comment is written, or a panel covers the text, the bar steps aside.
          hidden={comments.mode.composing || (!docked && (panels.links || panels.comments))}
          onDone={comments.mode.exit}
        />
        <NoteCommentFloats column={column} {...comments.floats} />
      </div>
      <NoteSideColumn anyOpen={panels.links || panels.comments} onDismiss={() => setShownPanels(NO_PANELS)}>
        <NoteLinksPanel noteId={noteId} groups={linkGroups} failed={linksFailed} open={panels.links} onOpenChange={showLinks} />
        <NoteCommentsPanel open={panels.comments} {...comments.panel} />
      </NoteSideColumn>
    </div>
  );
}
