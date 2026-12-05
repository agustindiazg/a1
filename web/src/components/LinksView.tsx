import { useEffect, useState, type FormEvent } from "react";
import { Input } from "@ui-sdk/react/input";
import { Menu, MenuContent, MenuItem, MenuItemIcon, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { EllipsisIcon, FolderInputIcon, LinkIcon, LockIcon, PlusIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { GroupedCreateRow, GroupedEntryContent, groupedEntryTargetClass } from "@/components/GroupedEntry";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { Button, buttonVariants } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { toast } from "@/components/ui/toaster";
import { api } from "@/lib/api";
import { formatRelativeTime } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { actions, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { Project, SavedLink } from "../../../shared/types.ts";

function ContainerPicker({ value, onChange, projects }: {
  value: number | null;
  onChange: (value: number | null) => void;
  projects: ReadonlyMap<number, Project>;
}) {
  const locale = useLocale();
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("links.destination", locale)}</span>
      <select
        className="h-11 w-full min-w-0 rounded-xl border border-input bg-[var(--app-surface)] px-3 text-base md:h-9 md:rounded-lg md:text-sm"
        value={value ?? ""}
        onChange={(event) => onChange(event.target.value ? Number(event.target.value) : null)}
      >
        <option value="">{t("links.private", locale)}</option>
        {[...projects.values()].map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select>
      {value !== null && <span className="text-xs text-muted-foreground">{t("links.shared", locale)}</span>}
    </label>
  );
}

const inputClass = "h-11 w-full rounded-xl bg-[var(--app-surface)] text-base md:h-10 md:rounded-lg md:text-sm";

function LinkEditor({ projectId, link, onClose }: { projectId: number | null; link?: SavedLink; onClose: () => void }) {
  const { projects } = useStore();
  const locale = useLocale();
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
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
      else await api("POST", "/api/links", { url: url.trim(), title: title.trim(), projectId: destination });
      actions.invalidateLinks();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("links.actionError", locale));
    } finally {
      setPending(false);
    }
  }

  return (
    <ResponsiveSheet
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={t(link ? "links.moveTitle" : "links.new", locale)}
      description={link?.title}
      closeLabel={t("common.cancel", locale)}
      dismissible={!pending}
      dialogClassName="max-w-md gap-5"
      footer={null}
    >
      <form onSubmit={(event) => void save(event)} className="flex flex-col gap-4">
        {!link && (
          <>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("links.url", locale)}</span>
              <Input className={inputClass} value={url} onChange={(e) => setUrl(e.target.value)} type="url" required maxLength={4096} placeholder="https://…" />
            </label>
            <Input className={inputClass} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={t("links.title", locale)} aria-label={t("links.title", locale)} />
          </>
        )}
        <ContainerPicker value={destination} onChange={setDestination} projects={projects} />
        {link && destination === null && <p className="text-xs text-muted-foreground">{t("links.movePrivate", locale)}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" disabled={pending || !canSave} className="h-11 w-full md:h-9 md:w-auto md:self-end">
          {t(link ? "links.move" : "links.save", locale)}
        </Button>
      </form>
    </ResponsiveSheet>
  );
}

export function LinkComposerDialog() {
  const { linkComposer } = useStore();
  return linkComposer && <LinkEditor key={String(linkComposer.projectId)} projectId={linkComposer.projectId} onClose={() => actions.closeLinkComposer()} />;
}

function LinkRow({ link }: { link: SavedLink }) {
  const locale = useLocale();
  const [moving, setMoving] = useState(false);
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
    <div className="ios-grouped-row flex min-w-0 items-center active:bg-muted/50 md:hover:bg-muted/40">
      <a href={link.url} target="_blank" rel="noopener noreferrer" className={cn(groupedEntryTargetClass, "flex-1 no-underline")}>
        <GroupedEntryContent
          icon={<LinkIcon className="size-4 text-muted-foreground" />}
          title={link.title}
          subtitle={new URL(link.url).hostname}
          trailing={formatRelativeTime(link.createdAt, locale)}
        />
      </a>
      <Menu presentation="auto" onAction={(value) => {
        if (value === "move") setMoving(true);
        if (value === "delete") void remove();
      }}>
        <MenuTrigger aria-label={t("links.options", locale)} className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "mr-1.5 size-10 shrink-0 md:size-8")} disabled={deleting}>
          <EllipsisIcon aria-hidden="true" />
        </MenuTrigger>
        <MenuContent align="end" collisionPadding={8}>
          <MenuItem value="move">
            <MenuItemIcon><FolderInputIcon /></MenuItemIcon>{t("notes.moveTo", locale)}
          </MenuItem>
          <MenuSeparator />
          <MenuItem value="delete" destructive>
            <MenuItemIcon><Trash2Icon /></MenuItemIcon>{t("links.delete", locale)}
          </MenuItem>
        </MenuContent>
      </Menu>
      {moving && <LinkEditor projectId={link.projectId} link={link} onClose={() => setMoving(false)} />}
    </div>
  );
}

function LinkList({ links, onCreate }: { links: SavedLink[]; onCreate?: () => void }) {
  const locale = useLocale();
  return (
    <div className="ios-grouped-card">
      {links.map((link) => <LinkRow key={`${link.id}:${link.projectId}`} link={link} />)}
      {onCreate && <GroupedCreateRow label={t("links.new", locale)} onClick={onCreate} />}
    </div>
  );
}

function useVisibleLinks() {
  const { projects, linkRevision, status } = useStore();
  const [links, setLinks] = useState<SavedLink[] | null>(null);
  const [failed, setFailed] = useState(false);
  const membership = [...projects.keys()].sort((a, b) => a - b).join(",");

  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    api<SavedLink[]>("GET", "/api/links", undefined, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setLinks(result); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [linkRevision, status, membership]);

  return { links: links?.filter((link) => link.projectId === null || projects.has(link.projectId)) ?? null, projects, failed };
}

const groupHeading = "flex items-center gap-1.5 px-2 text-[12px] font-semibold tracking-wide text-muted-foreground uppercase md:px-0";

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
    <div className="task-view mx-auto flex w-full max-w-[960px] flex-col gap-5 px-4 pt-0 pb-6 md:gap-6 md:px-10 md:py-8">
      <div aria-hidden="true" className="ios-mobile-topbar flex items-center justify-end gap-2 md:hidden" />
      <header className="flex items-center justify-between gap-2">
        <h1 tabIndex={-1} data-list-heading className="text-[32px] leading-[1.12] font-bold tracking-[-0.03em] outline-none md:text-[28px] md:font-semibold md:tracking-[-0.025em]">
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
            className="h-full min-w-0 flex-1 bg-transparent text-[16px] text-foreground outline-none placeholder:text-muted-foreground md:text-[14px]"
          />
        </label>
      )}

      {failed && <LoadError />}
      {links === null && !failed && <p role="status" className="text-sm text-muted-foreground">{t("links.loading", locale)}</p>}
      {links?.length === 0 && (
        <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
          <LinkIcon aria-hidden="true" className="mb-1 size-10 stroke-[1.5] text-muted-foreground/70" />
          <p className="text-[17px] font-semibold text-foreground">{t("links.none", locale)}</p>
          <p className="max-w-xs text-[14px] text-muted-foreground">{t("links.emptyHint", locale)}</p>
        </div>
      )}
      {needle && groups.size === 0 && Boolean(links?.length) && <p className="px-1 text-[14px] text-muted-foreground">{t("links.noResults", locale)}</p>}
      {groups.has(null) && (
        <section className="flex flex-col gap-2">
          <h2 className={groupHeading}><LockIcon aria-hidden="true" className="size-3.5" />{t("links.privateGroup", locale)}</h2>
          <LinkList links={groups.get(null)!} />
        </section>
      )}
      {[...projects.values()].filter((project) => groups.has(project.id)).map((project) => (
        <section key={project.id} className="flex flex-col gap-2">
          <h2 className={groupHeading}>
            <button type="button" onClick={() => actions.selectProject(project.id)} className="inline-flex items-center gap-1.5 hover:text-foreground">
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

export function ProjectLinks({ projectId }: { projectId: number }) {
  const locale = useLocale();
  const { links } = useVisibleLinks();
  const inProject = links?.filter((link) => link.projectId === projectId);
  if (!inProject?.length) return null;
  return (
    <section className="flex flex-col gap-2" aria-label={t("nav.links", locale)}>
      <h2 className={groupHeading}>{t("nav.links", locale)}</h2>
      <LinkList links={inProject} onCreate={() => actions.openLinkComposer(projectId)} />
    </section>
  );
}
