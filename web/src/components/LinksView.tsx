import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronDownIcon, LinkIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { Input } from "@ui-sdk/react/input";
import { api } from "@/lib/api";
import { t, useLocale } from "@/lib/i18n";
import { actions, useStore } from "@/lib/store";
import type { Project, SavedLink } from "../../../shared/types.ts";

const selectClass = "min-w-0 rounded-md border border-input bg-background px-2 py-1.5 text-sm";

function ContainerPicker({ value, onChange, projects, label }: {
  value: number | null;
  onChange: (value: number | null) => void;
  projects: ReadonlyMap<number, Project>;
  label: string;
}) {
  const locale = useLocale();
  return (
    <select aria-label={label} className={selectClass} value={value ?? ""} onChange={(event) => onChange(event.target.value ? Number(event.target.value) : null)}>
      <option value="">{t("links.private", locale)}</option>
      {[...projects.values()].map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
    </select>
  );
}

function LinkComposer({ projectId, onClose }: { projectId: number | null; onClose: () => void }) {
  const { projects } = useStore();
  const locale = useLocale();
  const urlRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [destination, setDestination] = useState(projectId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const canSave = destination === null || projects.has(destination);

  useEffect(() => { urlRef.current?.focus(); }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || pending) return;
    setPending(true);
    setError("");
    try {
      await api<SavedLink>("POST", "/api/links", { url: url.trim(), title: title.trim(), projectId: destination });
      actions.invalidateLinks();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("links.actionError", locale));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(event) => void save(event)} className="flex flex-col gap-2 rounded-xl border bg-card p-3">
      <Input ref={urlRef} value={url} onChange={(e) => setUrl(e.target.value)} type="url" required maxLength={4096} placeholder="https://…" aria-label={t("links.url", locale)} />
      <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder={t("links.title", locale)} aria-label={t("links.title", locale)} />
      <ContainerPicker value={destination} onChange={setDestination} projects={projects} label={t("links.destination", locale)} />
      {destination !== null && <p className="text-xs text-muted-foreground">{t("links.shared", locale)}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={pending}>{t("common.cancel", locale)}</Button>
        <Button type="submit" size="sm" disabled={pending || !canSave}>{t("links.save", locale)}</Button>
      </div>
    </form>
  );
}

function LinkRow({ link, projects }: { link: SavedLink; projects: ReadonlyMap<number, Project> }) {
  const locale = useLocale();
  const [destination, setDestination] = useState(link.projectId);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const target = destination !== null ? projects.get(destination) : undefined;
  const container = link.projectId === null ? t("links.private", locale) : projects.get(link.projectId)?.name;

  async function change(action: "move" | "delete") {
    if (pending || (action === "move" && destination !== null && !target)) return;
    setPending(true);
    setError(false);
    const remove = action === "delete";
    try {
      const approved = await confirm({
        title: t(remove ? "links.delete" : "links.moveTitle", locale),
        description: remove
          ? t("links.deleteConfirm", locale)
          : target ? `${target.name}: ${t("links.shared", locale)}` : t("links.movePrivate", locale),
        action: t(remove ? "links.delete" : "links.move", locale),
        destructive: remove,
      });
      if (!approved) return;
      await api(remove ? "DELETE" : "PATCH", `/api/links/${link.id}`, remove ? undefined : { projectId: destination });
      actions.invalidateLinks();
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <li className="min-w-0 space-y-2 rounded-xl border bg-card p-3">
      <div className="flex items-start gap-2.5">
        <LinkIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <a href={link.url} target="_blank" rel="noopener noreferrer" className="block truncate font-medium hover:underline">{link.title}</a>
          <p className="truncate text-xs text-muted-foreground" title={link.url}>{new URL(link.url).hostname} · {container}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <ContainerPicker value={destination} onChange={setDestination} projects={projects} label={t("links.projectLabel", locale)} />
        <Button type="button" variant="outline" size="sm" disabled={pending || destination === link.projectId || (destination !== null && !target)} onClick={() => void change("move")}>{t("links.move", locale)}</Button>
        <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => void change("delete")}>{t("links.delete", locale)}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{t("links.actionError", locale)}</p>}
    </li>
  );
}

function LinksList({ projectId, searchable = false }: { projectId?: number; searchable?: boolean }) {
  const { projects, linkRevision, status } = useStore();
  const locale = useLocale();
  const [links, setLinks] = useState<SavedLink[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const membership = [...projects.keys()].sort((a, b) => a - b).join(",");

  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    api<SavedLink[]>("GET", "/api/links", undefined, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setLinks(result); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [linkRevision, status, membership]);

  const needle = query.trim().toLocaleLowerCase();
  const visible = (links ?? []).filter((link) =>
    (link.projectId === null || projects.has(link.projectId)) &&
    (projectId === undefined || link.projectId === projectId) &&
    (!needle || link.title.toLocaleLowerCase().includes(needle) || link.url.toLowerCase().includes(needle)),
  );

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {searchable && (
        <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("links.search", locale)} aria-label={t("links.search", locale)} />
      )}
      {failed && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("links.loadError", locale)}{" "}
          <button type="button" className="underline" onClick={() => actions.invalidateLinks()}>{t("links.retry", locale)}</button>
        </p>
      )}
      {visible.length > 0 ? (
        <ul className="grid gap-2">
          {visible.map((link) => <LinkRow key={`${link.id}:${link.projectId}`} link={link} projects={projects} />)}
        </ul>
      ) : !failed && (
        <p className="text-sm text-muted-foreground">{t(links === null ? "links.loading" : needle ? "links.noResults" : "links.none", locale)}</p>
      )}
    </div>
  );
}

export function LinksHomeView() {
  const { linkComposerOpen } = useStore();
  const locale = useLocale();
  return (
    <div className="task-view mx-auto flex w-full max-w-[960px] flex-col gap-5 px-4 pt-0 pb-6 md:gap-6 md:px-10 md:py-8">
      <div aria-hidden="true" className="ios-mobile-topbar md:hidden" />
      <header className="flex items-center justify-between gap-2">
        <h1 tabIndex={-1} data-list-heading className="text-[32px] font-bold tracking-tight outline-none md:text-[28px]">{t("nav.links", locale)}</h1>
        <Button type="button" size="sm" onClick={() => actions.openLinkComposer()} disabled={linkComposerOpen}><PlusIcon />{t("links.new", locale)}</Button>
      </header>
      {linkComposerOpen && <LinkComposer projectId={null} onClose={() => actions.closeLinkComposer()} />}
      <LinksList searchable />
    </div>
  );
}

export function ProjectLinks({ projectId }: { projectId: number }) {
  const locale = useLocale();
  const [expanded, setExpanded] = useState(false);
  const [composing, setComposing] = useState(false);
  return (
    <details className="rounded-xl border p-3" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium">
        <ChevronDownIcon aria-hidden="true" className="size-4 text-muted-foreground" />{t("nav.links", locale)}
      </summary>
      {expanded && (
        <div className="mt-3 flex flex-col gap-3">
          {composing ? <LinkComposer projectId={projectId} onClose={() => setComposing(false)} /> : (
            <Button type="button" size="sm" variant="outline" className="self-start" onClick={() => setComposing(true)}><PlusIcon />{t("links.new", locale)}</Button>
          )}
          <LinksList projectId={projectId} />
        </div>
      )}
    </details>
  );
}
