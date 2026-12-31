import { DraftTags, EntityTags, TagPills, useTagColors } from "@/components/TagField";
import { useEffect, useId, useMemo, useState, type FormEvent } from "react";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerHandle, DrawerTitle } from "@ui-sdk/react/drawer";
import { Menu, MenuContent, MenuItem, MenuItemIcon, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { CheckIcon, ChevronRightIcon, EllipsisIcon, ExternalLinkIcon, FolderInputIcon, InfoIcon, LinkIcon, LockIcon, PlusIcon, SearchIcon, Trash2Icon, XIcon } from "lucide-react";
import { GroupedEntryContent, groupedEntryTargetClass } from "@/components/GroupedEntry";
import { ContainerPicker } from "@/components/ContainerPicker";
import { ProjectSectionHeader } from "@/components/ProjectSectionHeader";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { Button, buttonVariants } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { toast } from "@/components/ui/toaster";
import { api } from "@/lib/api";
import { formatRelativeTime } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { useIsMobile } from "@/lib/media";
import { actions, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { SavedLink } from "../../../shared/types.ts";

const captureInput = "w-full border-0 bg-transparent px-4 py-3 text-base leading-snug text-foreground outline-none placeholder:text-muted-foreground";

function LinkEditor({ projectId, link, onClose }: { projectId: number | null; link?: SavedLink; onClose: () => void }) {
  const { projects } = useStore();
  const locale = useLocale();
  const mobile = useIsMobile();
  const formId = useId();
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [destination, setDestination] = useState(projectId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const canSave = (destination === null || projects.has(destination)) && (link ? destination !== link.projectId : Boolean(url.trim()));

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || pending) return;
    setPending(true);
    setError("");
    try {
      if (link) await api("PATCH", `/api/links/${link.id}`, { projectId: destination });
      else await api("POST", "/api/links", { url: url.trim(), title: title.trim(), projectId: destination, tags });
      actions.invalidateLinks();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("links.actionError", locale));
    } finally {
      setPending(false);
    }
  }

  const sheetTitle = t(link ? "links.moveTitle" : "links.new", locale);
  const submitLabel = t(link ? "links.move" : "links.save", locale);
  const compactCapture = mobile && !link;
  const form = (
    <form
      id={formId}
      onSubmit={(event) => void save(event)}
      className={cn("flex min-h-0 flex-col gap-3", compactCapture && "flex-1 overflow-y-auto overscroll-y-contain px-4 pt-1 pb-4")}
    >
      {!link && (
        <div className="ios-grouped-card flex flex-col md:rounded-lg md:border">
          <label className="ios-grouped-row">
            <span className="sr-only">{t("links.url", locale)}</span>
            <input className={cn(captureInput, "font-medium")} value={url} onChange={(e) => setUrl(e.target.value)} type="url" required maxLength={4096} placeholder="https://…" autoCapitalize="none" autoCorrect="off" />
          </label>
          <label className="ios-grouped-row">
            <span className="sr-only">{t("links.title", locale)}</span>
            <input className={captureInput} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={t("links.title", locale)} />
          </label>
        </div>
      )}
      <ContainerPicker value={destination} onChange={setDestination} projects={projects} />
      {!link && <div className="flex"><DraftTags tags={tags} onChange={setTags} projectId={destination} /></div>}
      {link && destination === null && <p className="text-xs text-muted-foreground">{t("links.movePrivate", locale)}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!compactCapture && (
        <Button type="submit" disabled={pending || !canSave} className="h-11 w-full md:h-9 md:w-auto md:self-end">{submitLabel}</Button>
      )}
    </form>
  );

  if (compactCapture) {
    return (
      <Drawer side="bottom" open dismissible={!pending} onOpenChange={(open) => { if (!open) onClose(); }}>
        <DrawerBackdrop className="bg-black/35" />
        <DrawerContent className="ios-sheet ios-capture-sheet">
          <div className="flex shrink-0 flex-col items-center pt-2 pb-1"><DrawerHandle aria-label={sheetTitle} /></div>
          <div className="flex shrink-0 items-center justify-between gap-3 px-4 pt-1 pb-3">
            <DrawerClose className="ios-sheet-close" disabled={pending} aria-label={t("common.cancel", locale)}><XIcon aria-hidden="true" /></DrawerClose>
            <DrawerTitle className="text-base font-semibold tracking-[-0.015em]">{sheetTitle}</DrawerTitle>
            <button type="submit" form={formId} disabled={pending || !canSave} aria-label={submitLabel} className="ios-sheet-confirm"><CheckIcon aria-hidden="true" /></button>
          </div>
          {form}
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <ResponsiveSheet
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={sheetTitle}
      description={link?.title}
      closeLabel={t("common.cancel", locale)}
      dismissible={!pending}
      dialogClassName="max-w-md gap-4"
      footer={null}
    >
      {form}
    </ResponsiveSheet>
  );
}

function LinkDetails({ link, onClose, onMove }: { link: SavedLink; onClose: () => void; onMove: () => void }) {
  const { projects } = useStore();
  const locale = useLocale();
  const project = link.projectId === null ? null : projects.get(link.projectId);
  return (
    <ResponsiveSheet
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t("links.details", locale)}
      dialogClassName="max-w-md gap-4"
      footer={null}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground"><LinkIcon className="size-5" /></span>
          <h3 className="min-w-0 break-words text-2xl leading-tight font-semibold tracking-tight">{link.title}</h3>
        </div>
        <div className="ios-grouped-card md:rounded-lg md:border">
          <div className="ios-grouped-row px-3 py-3">
            <span className="text-xs font-semibold text-muted-foreground">{t("links.url", locale)}</span>
            <p className="mt-1 [overflow-wrap:anywhere] text-sm">{link.url}</p>
          </div>
          <button
            type="button" onClick={onMove}
            className="ios-grouped-row flex min-h-12 w-full items-center gap-2 px-3 text-left text-sm active:bg-muted/50 md:hover:bg-muted/40"
          >
            {project ? <ProjectGlyph project={project} size="sm" /> : <LockIcon aria-hidden="true" className="size-4 text-muted-foreground" />}
            <span className="min-w-0 flex-1 truncate">{project?.name ?? t("links.private", locale)}</span>
            <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/70" />
          </button>
        </div>
        <div className="flex"><EntityTags entity="links" id={link.id} tags={link.tags} projectId={link.projectId} /></div>
        <a
          href={link.url} target="_blank" rel="noopener noreferrer"
          className={cn(buttonVariants(), "inline-flex h-11 items-center justify-center gap-2 no-underline md:h-9 md:self-end")}
        >
          <ExternalLinkIcon aria-hidden="true" className="size-4" />{t("links.open", locale)}
        </a>
      </div>
    </ResponsiveSheet>
  );
}

export function LinkComposerDialog() {
  const { linkComposer } = useStore();
  return linkComposer && <LinkEditor key={String(linkComposer.projectId)} projectId={linkComposer.projectId} onClose={() => actions.closeLinkComposer()} />;
}

type LinkSheet = "details" | "move" | null;

/** A link's menu and the sheets it opens. With `sheet`, the place it is in opens them too; else the menu offers the details. */
export function LinkMenu({ link, className, sheet: outer }: {
  link: SavedLink;
  className?: string;
  sheet?: { value: LinkSheet; onChange: (sheet: LinkSheet) => void };
}) {
  const locale = useLocale();
  const [own, setOwn] = useState<LinkSheet>(null);
  const sheet = outer?.value ?? own;
  const setSheet = outer?.onChange ?? setOwn;
  const [deleting, setDeleting] = useState(false);

  async function remove() {
    if (deleting) return;
    const approved = await confirm({
      title: t("links.delete", locale),
      description: t("links.deleteConfirm", locale),
      action: t("links.delete", locale),
      destructive: true,
    });
    if (!approved) return;
    setDeleting(true);
    try {
      await api("DELETE", `/api/links/${link.id}`);
      actions.invalidateLinks();
    } catch {
      toast.error(t("links.actionError", locale));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Menu presentation="auto" onAction={(value) => {
        if (value === "details" || value === "move") setSheet(value);
        if (value === "delete") void remove();
      }}>
        <MenuTrigger aria-label={t("links.options", locale)} className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "size-10 shrink-0 md:size-8", className)} disabled={deleting}>
          <EllipsisIcon aria-hidden="true" />
        </MenuTrigger>
        <MenuContent align="end" collisionPadding={8}>
          {!outer && (
            <MenuItem value="details">
              <MenuItemIcon><InfoIcon /></MenuItemIcon>{t("links.details", locale)}
            </MenuItem>
          )}
          <MenuItem value="move">
            <MenuItemIcon><FolderInputIcon /></MenuItemIcon>{t("notes.moveTo", locale)}
          </MenuItem>
          <MenuSeparator />
          <MenuItem value="delete" destructive>
            <MenuItemIcon><Trash2Icon /></MenuItemIcon>{t("links.delete", locale)}
          </MenuItem>
        </MenuContent>
      </Menu>
      {sheet === "details" && <LinkDetails link={link} onClose={() => setSheet(null)} onMove={() => setSheet("move")} />}
      {sheet === "move" && <LinkEditor projectId={link.projectId} link={link} onClose={() => setSheet(null)} />}
    </>
  );
}

function LinkRow({ link }: { link: SavedLink }) {
  const locale = useLocale();
  const target = new URL(link.url);
  const subtitle = link.title === target.hostname ? (target.pathname === "/" ? undefined : target.pathname) : target.hostname;
  const [sheet, setSheet] = useState<LinkSheet>(null);
  const colors = useTagColors(link.projectId);

  return (
    <div className="ios-grouped-row flex min-w-0 items-center active:bg-muted/50 md:hover:bg-muted/40">
      <button type="button" onClick={() => setSheet("details")} className={cn(groupedEntryTargetClass, "flex-1")}>
        <GroupedEntryContent
          icon={<LinkIcon className="size-4 text-muted-foreground" />}
          title={link.title}
          subtitle={subtitle}
          tags={<TagPills tags={link.tags} colors={colors} size="sm" className="mt-1 flex-nowrap overflow-hidden" />}
          trailing={formatRelativeTime(link.createdAt, locale)}
        />
      </button>
      <a
        href={link.url} target="_blank" rel="noopener noreferrer" title={link.url} aria-label={`${t("links.open", locale)}: ${link.title}`}
        className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "inline-flex size-10 shrink-0 items-center justify-center text-inherit md:size-8")}
      >
        <ExternalLinkIcon aria-hidden="true" />
      </a>
      <LinkMenu link={link} className="mr-2" sheet={{ value: sheet, onChange: setSheet }} />
    </div>
  );
}

function LinkList({ links }: { links: SavedLink[] }) {
  return (
    <div className="ios-grouped-card">
      {links.map((link) => <LinkRow key={`${link.id}:${link.projectId}`} link={link} />)}
    </div>
  );
}

/** The last ones loaded, so another project's page starts with its links instead of filling in. */
let lastLinks: { userId: number | undefined; links: SavedLink[] } | null = null;

export function useVisibleLinks() {
  const { projects, linkRevision, status, user } = useStore();
  const userId = user?.id;
  const [links, setLinks] = useState(() => (lastLinks?.userId === userId ? (lastLinks?.links ?? null) : null));
  const [loadedFor, setLoadedFor] = useState("");
  const [failed, setFailed] = useState(false);
  const membership = [...projects.keys()].sort((a, b) => a - b).join(",");
  const request = `${linkRevision}:${status}:${membership}`;

  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    api<SavedLink[]>("GET", "/api/links", undefined, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        lastLinks = { userId, links: result };
        setLinks(result);
        setLoadedFor(request);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [request, userId]);

  // Same array until the links or projects change, so callers can memoize on it.
  const visible = useMemo(() => links?.filter((link) => link.projectId === null || projects.has(link.projectId)) ?? null, [links, projects]);
  return { links: visible, projects, failed, /** They answer the latest request, not an earlier one. */ fresh: loadedFor === request };
}

const groupHeading = "flex items-center gap-2 px-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase md:px-0";

function LoadError() {
  const locale = useLocale();
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {t("links.loadError", locale)}{" "}
      <button type="button" className="underline" onClick={() => actions.invalidateLinks()}>{t("links.retry", locale)}</button>
    </p>
  );
}

export function LinksHomeView() {
  const { links, projects, failed } = useVisibleLinks();
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const groups = new Map<number | null, SavedLink[]>();
  for (const link of links ?? []) {
    if (needle && !link.title.toLocaleLowerCase().includes(needle) && !link.url.toLowerCase().includes(needle)) continue;
    const group = groups.get(link.projectId) ?? [];
    group.push(link);
    groups.set(link.projectId, group);
  }

  return (
    <div className="task-view mx-auto flex w-full max-w-[960px] flex-col gap-4 px-4 pt-0 pb-6 md:gap-6 md:px-8 md:py-8">
      <div aria-hidden="true" className="ios-mobile-topbar flex items-center justify-end gap-2 md:hidden" />
      <header className="flex items-center justify-between gap-2">
        <h1 tabIndex={-1} data-list-heading className="text-2xl leading-tight font-semibold tracking-[-0.03em] outline-none md:text-2xl md:font-semibold md:tracking-[-0.025em]">
          {t("nav.links", locale)}
        </h1>
        <Button size="sm" className="hidden md:inline-flex" onClick={() => actions.openLinkComposer()}>
          <PlusIcon /><span>{t("links.new", locale)}</span>
        </Button>
      </header>

      {Boolean(links?.length) && (
        <label className="flex h-10 items-center gap-2 rounded-xl bg-[var(--app-surface)] px-3 text-muted-foreground md:h-9 md:rounded-lg md:border md:bg-background">
          <SearchIcon aria-hidden="true" className="size-4 shrink-0" />
          <input
            type="search" value={query} onChange={(event) => setQuery(event.target.value)}
            placeholder={t("links.search", locale)} aria-label={t("links.search", locale)}
            className="h-full min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground md:text-sm"
          />
        </label>
      )}

      {failed && <LoadError />}
      {links === null && !failed && <p role="status" className="text-sm text-muted-foreground">{t("links.loading", locale)}</p>}
      {links?.length === 0 && (
        <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
          <LinkIcon aria-hidden="true" className="mb-1 size-10 stroke-[1.5] text-muted-foreground/70" />
          <p className="text-base font-semibold text-foreground">{t("links.none", locale)}</p>
          <p className="max-w-xs text-sm text-muted-foreground">{t("links.emptyHint", locale)}</p>
        </div>
      )}
      {needle && groups.size === 0 && Boolean(links?.length) && <p className="px-1 text-sm text-muted-foreground">{t("links.noResults", locale)}</p>}
      {groups.has(null) && (
        <section className="flex flex-col gap-2">
          <h2 className={groupHeading}><LockIcon aria-hidden="true" className="size-3.5" />{t("links.privateGroup", locale)}</h2>
          <LinkList links={groups.get(null)!} />
        </section>
      )}
      {[...projects.values()].filter((project) => groups.has(project.id)).map((project) => (
        <section key={project.id} className="flex flex-col gap-2">
          <h2 className={groupHeading}>
            <button type="button" onClick={() => actions.selectProject(project.id)} className="inline-flex items-center gap-2 hover:text-foreground">
              {(project.icon || project.color) && <ProjectGlyph project={project} size="sm" fallback={null} />}
              {project.name}
            </button>
          </h2>
          <LinkList links={groups.get(project.id)!} />
        </section>
      ))}
    </div>
  );
}

/** The links of all the projects a custom view joins (new ones go in the first). */
export function ProjectLinks({ projectIds }: { projectIds: readonly number[] }) {
  const locale = useLocale();
  const { links } = useVisibleLinks();
  const inProject = links?.filter((link) => link.projectId !== null && projectIds.includes(link.projectId));
  if (!inProject?.length) return null;
  return (
    <section className="flex flex-col gap-2" aria-label={t("nav.links", locale)}>
      <ProjectSectionHeader
        title={t("nav.links", locale)}
        action={{ label: t("links.new", locale), onClick: () => actions.openLinkComposer(projectIds[0]) }}
      />
      <LinkList links={inProject} />
    </section>
  );
}
