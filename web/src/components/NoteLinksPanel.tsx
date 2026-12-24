import { useEffect, useState, type FormEvent } from "react";
import { Drawer, DrawerBackdrop, DrawerContent, DrawerHandle, DrawerTitle } from "@ui-sdk/react/drawer";
import { LinkIcon, PlusIcon, XIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { api, ApiRequestError } from "@/lib/api";
import { t, useLocale } from "@/lib/i18n";
import { useCanSplitDetail, useIsMobile } from "@/lib/media";
import { normalizeLinkInput, type NoteLinkGroups } from "@/lib/note-links";
import { useSidebarCollapsed } from "@/lib/sidebar";
import { actions } from "@/lib/store";
import { cn } from "@/lib/utils";

type PanelProps = {
  noteId: number;
  groups: NoteLinkGroups;
  failed: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** The header button that shows and hides a note's links panel, with how many links it has. */
export function NoteLinksButton({
  count,
  open,
  onToggle,
  glass = false,
  className,
}: {
  count: number;
  open: boolean;
  onToggle: () => void;
  glass?: boolean;
  className?: string;
}) {
  const locale = useLocale();
  if (glass) {
    return (
      <button
        type="button"
        aria-label={`${t("noteLinks.title", locale)}${count ? ` (${count})` : ""}`}
        aria-expanded={open}
        data-note-links-toggle=""
        onClick={onToggle}
        className="ios-glass-icon-btn"
      >
        <LinkIcon aria-hidden="true" />
      </button>
    );
  }
  return (
    <button
      type="button"
      aria-label={t("noteLinks.title", locale)}
      aria-expanded={open}
      title={t("noteLinks.title", locale)}
      data-note-links-toggle=""
      onClick={onToggle}
      className={cn(
        buttonVariants({ variant: "ghost", size: "sm" }),
        "inline-flex h-8 items-center justify-center gap-1.5 px-2 text-muted-foreground",
        open && "bg-muted text-foreground",
        className,
      )}
    >
      <LinkIcon aria-hidden="true" className="size-4" />
      {count > 0 && <span className="text-[12.5px] tabular-nums">{count}</span>}
    </button>
  );
}

function hostOf(url: string): string {
  try {
    const { hostname, pathname } = new URL(url);
    return pathname === "/" ? hostname : `${hostname}${pathname}`;
  } catch {
    return url;
  }
}

function LinkRow({ url, title, onRemove }: { url: string; title: string | null; onRemove?: () => void }) {
  const locale = useLocale();
  const host = hostOf(url);
  return (
    <li className="group flex min-w-0 items-center gap-1 rounded-lg active:bg-muted/50 md:hover:bg-muted/50">
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        title={url}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-2 no-underline outline-offset-[-2px] md:py-1.5"
      >
        <span
          aria-hidden="true"
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
        >
          <LinkIcon className="size-3.5" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-[14px] leading-snug text-foreground md:text-[13px]">{title ?? host}</span>
          {title && title !== host && (
            <span className="truncate text-[12px] leading-snug text-muted-foreground md:text-[11.5px]">{host}</span>
          )}
        </span>
      </a>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`${t("noteLinks.remove", locale)}: ${title ?? host}`}
          className="mr-1 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground md:size-7 md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100"
        >
          <XIcon aria-hidden="true" className="size-3.5" />
        </button>
      )}
    </li>
  );
}

const sectionHeading = "px-2 text-[11.5px] font-semibold tracking-wide text-muted-foreground uppercase";

/** One field: paste an address, press Enter, and it's saved with the note. */
function AddLinkForm({ noteId }: { noteId: number }) {
  const locale = useLocale();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitted = draft;
    const url = normalizeLinkInput(submitted);
    if (!url || pending) return;
    setPending(true);
    setError("");
    try {
      await api("POST", "/api/links", { url, noteId });
      setDraft((current) => (current === submitted ? "" : current)); // a link pasted meanwhile stays

      actions.invalidateLinks();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("links.actionError", locale));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(event) => void add(event)} className="flex flex-col gap-1.5 px-2">
      <div className="flex h-10 items-center gap-1 rounded-lg border border-input bg-background pr-1 pl-3 focus-within:border-ring md:h-9">
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          type="text"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={4096}
          placeholder={t("noteLinks.add", locale)}
          aria-label={t("noteLinks.add", locale)}
          className="h-full min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-muted-foreground md:text-[13px]"
        />
        <Button
          type="submit"
          variant="ghost"
          size="icon-sm"
          disabled={pending || !draft.trim()}
          aria-label={t("links.save", locale)}
        >
          <PlusIcon />
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

function NoteLinksContent({ noteId, groups, failed }: { noteId: number; groups: NoteLinkGroups; failed: boolean }) {
  const locale = useLocale();

  async function remove(id: number) {
    try {
      // Only while it's still pinned here: someone may have made it a line of the text meanwhile.
      await api("DELETE", `/api/links/${id}?pinnedTo=${noteId}`);
      actions.invalidateLinks();
      toast(t("noteLinks.removed", locale), {
        action: {
          label: t("common.undo", locale),
          onAction: () =>
            void api("POST", `/api/links/${id}/restore`).then(
              () => actions.invalidateLinks(),
              () => toast.error(t("links.actionError", locale)),
            ),
        },
      });
    } catch (err) {
      const moved = err instanceof ApiRequestError && err.status === 409;
      if (moved) actions.invalidateLinks();
      toast.error(t(moved ? "noteLinks.notPinned" : "links.actionError", locale));
    }
  }

  return (
    <div className="flex min-h-0 flex-col gap-4">
      <AddLinkForm noteId={noteId} />

      {failed && (
        <p role="status" className="px-2 text-[13px] leading-snug text-muted-foreground">
          {t("links.loadError", locale)}{" "}
          <button type="button" className="underline" onClick={() => actions.invalidateLinks()}>
            {t("links.retry", locale)}
          </button>
        </p>
      )}

      {groups.count === 0 && !failed && (
        <p className="px-2 text-[13px] leading-snug text-muted-foreground">{t("noteLinks.empty", locale)}</p>
      )}

      {groups.saved.length > 0 && (
        <section aria-label={t("noteLinks.saved", locale)} className="flex flex-col gap-1">
          <h3 className={sectionHeading}>{t("noteLinks.saved", locale)}</h3>
          <ul className="flex flex-col">
            {groups.saved.map((link) => (
              <LinkRow
                key={link.id}
                url={link.url}
                title={link.title}
                onRemove={link.pinnedNoteId === noteId ? () => void remove(link.id) : undefined}
              />
            ))}
          </ul>
        </section>
      )}

      {groups.inText.length > 0 && (
        <section aria-label={t("noteLinks.inText", locale)} className="flex flex-col gap-1">
          <h3 className={sectionHeading}>{t("noteLinks.inText", locale)}</h3>
          <ul className="flex flex-col">
            {groups.inText.map((found) => (
              <LinkRow key={found.url} url={found.url} title={found.title} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/**
 * A note's links, beside its text: docked at the right when there's room, over the right edge on a
 * tighter desktop, and a bottom drawer on phones.
 */
export function NoteLinksPanel({ noteId, groups, failed, open, onOpenChange }: PanelProps) {
  const locale = useLocale();
  const isMobile = useIsMobile();
  const canSplit = useCanSplitDetail(useSidebarCollapsed());
  const overlay = open && !isMobile && !canSplit;

  // Escape closes the panel when it floats over the note (unless a dialog or menu is open).
  useEffect(() => {
    if (!overlay) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]'))
        return;
      event.preventDefault();
      onOpenChange(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [overlay, onOpenChange]);

  if (isMobile) {
    return (
      <Drawer side="bottom" open={open} onOpenChange={onOpenChange}>
        <DrawerBackdrop className="bg-black/35" />
        <DrawerContent className="ios-sheet max-h-[80dvh]">
          <div className="flex shrink-0 flex-col items-center pt-2.5 pb-1.5">
            <DrawerHandle aria-label={t("noteLinks.close", locale)} />
          </div>
          <DrawerTitle className="shrink-0 px-5 pt-1 pb-3 text-[20px] leading-snug font-bold tracking-[-0.02em]">
            {t("noteLinks.title", locale)}
          </DrawerTitle>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-3 pb-6">
            <NoteLinksContent noteId={noteId} groups={groups} failed={failed} />
          </div>
        </DrawerContent>
      </Drawer>
    );
  }

  if (!open) return null;

  const body = (
    <>
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-3 pb-2">
        <h2 className="text-[13px] font-semibold">{t("noteLinks.title", locale)}</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("noteLinks.close", locale)}
          onClick={() => onOpenChange(false)}
        >
          <XIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <NoteLinksContent noteId={noteId} groups={groups} failed={failed} />
      </div>
    </>
  );

  if (canSplit) {
    return (
      <aside
        aria-label={t("noteLinks.title", locale)}
        data-note-links="split"
        className="sticky top-8 mt-8 mr-6 flex max-h-[calc(100dvh-6rem)] w-[288px] shrink-0 flex-col self-start overflow-hidden rounded-2xl border border-[var(--app-pane-border)] bg-[var(--app-surface)] shadow-[0_1px_3px_rgba(0,0,0,0.03)]"
      >
        {body}
      </aside>
    );
  }

  return (
    <>
      <div aria-hidden="true" onClick={() => onOpenChange(false)} className="fixed inset-0 z-30 bg-black/15" />
      <aside
        aria-label={t("noteLinks.title", locale)}
        data-note-links="overlay"
        className="fixed top-2.5 right-2.5 bottom-2.5 z-40 flex w-[min(340px,calc(100vw-28px))] flex-col overflow-hidden rounded-2xl border border-[var(--app-pane-border)] bg-[var(--app-surface)] shadow-2xl"
      >
        {body}
      </aside>
    </>
  );
}
