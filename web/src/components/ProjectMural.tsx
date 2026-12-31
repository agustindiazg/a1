import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { LinkMenu } from "@/components/LinksView";
import { NoteMenu } from "@/components/NoteList";
import { TagPills, useTagColors } from "@/components/TagField";
import { formatDueDateTime, formatRelativeTime } from "@/lib/dates";
import { useFocusFixup } from "@/lib/focus-fixup";
import { t, tf, useLocale, type I18nKey } from "@/lib/i18n";
import { imageThumbnailUrl, linkPreviewUrl } from "@/lib/images";
import { muralColumns, muralLayout, nextTasks, noteColor, siteColor, siteOf, type ProjectViewName } from "@/lib/project-mural";
import { projectColorVar } from "@/lib/project-style";
import { actions } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { SavedImage } from "../../../shared/images.ts";
import type { NoteMeta, SavedLink, Task } from "../../../shared/types.ts";

const VIEW_LABELS: Record<ProjectViewName, I18nKey> = {
  all: "projectView.all",
  tasks: "project.tasks",
  images: "nav.images",
  notes: "nav.notes",
  links: "nav.links",
};

/** Everything a project has, or one kind of it. */
export function ProjectViewChips({ views, value, onChange }: { views: readonly ProjectViewName[]; value: ProjectViewName; onChange: (view: ProjectViewName) => void }) {
  const locale = useLocale();
  if (views.length === 0) return null;
  return (
    <div role="group" aria-label={t("projectView.label", locale)} className="-mx-4 flex gap-1.5 overflow-x-auto px-4 py-1 [scrollbar-width:none] md:mx-0 md:-my-1 md:px-0">
      {views.map((view) => (
        <button
          key={view} type="button" aria-pressed={view === value} onClick={() => onChange(view)}
          className={cn(
            "h-10 shrink-0 rounded-full px-3.5 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-8",
            view === value ? "bg-foreground font-medium text-background" : "bg-[var(--app-surface)] text-foreground hover:bg-muted md:bg-muted/70",
          )}
        >
          {t(VIEW_LABELS[view], locale)}
        </button>
      ))}
    </div>
  );
}

const card = "group/card relative flex w-full flex-col overflow-hidden rounded-2xl text-left transition-shadow focus-within:shadow-md md:hover:shadow-md";
/** The whole card opens it; its menu stays above. */
const cardTarget = "outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset";
/** With a mouse, a card's menu waits for the pointer. */
const cardMenu =
  "absolute top-1 right-1 z-10 text-inherit pointer-fine:opacity-0 pointer-fine:group-focus-within/card:opacity-100 pointer-fine:group-hover/card:opacity-100 pointer-fine:aria-expanded:opacity-100";

/** A disc behind the menu, to see it over any picture. */
const overPicture = "before:absolute before:inset-1 before:-z-10 before:rounded-full before:bg-[var(--app-surface)]/85 hover:bg-transparent pointer-coarse:before:inset-1.5";

function NoteCard({ note, tasks }: { note: NoteMeta; tasks: readonly Task[] }) {
  const locale = useLocale();
  const done = tasks.filter((task) => task.done).length;
  return (
    <article className={cn(card, "gap-1.5 p-3.5 text-[var(--paper-ink)]")} style={{ background: `var(--paper-${noteColor(note.id)})` }}>
      {note.icon && <span aria-hidden="true" className="text-2xl leading-none">{note.icon}</span>}
      <h3 className={cn("line-clamp-3 text-base leading-snug font-semibold [overflow-wrap:anywhere]", !note.icon && "pr-7")}>
        <button type="button" onClick={() => actions.openNote(note.id)} className={cn(cardTarget, "text-left")}>{note.title}</button>
      </h3>
      {note.excerpt && <p className="line-clamp-5 text-sm leading-snug [overflow-wrap:anywhere] opacity-80">{note.excerpt}</p>}
      {tasks.length > 0 && (
        <div className="mt-1 flex flex-col gap-1.5">
          <span aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-black/12">
            <span className="block h-full rounded-full bg-[var(--paper-ink)]" style={{ width: `${(done / tasks.length) * 100}%` }} />
          </span>
          <span className="text-xs font-medium">{tf("projectView.noteProgress", { done, total: tasks.length }, locale)}</span>
        </div>
      )}
      <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs opacity-75">
        <span>{formatRelativeTime(note.updatedAt, locale)}</span>
        {note.tags?.map((tag) => <span key={tag} className="font-medium [overflow-wrap:anywhere]">#{tag}</span>)}
      </p>
      <NoteMenu note={note} className={cn(cardMenu, "hover:bg-black/10 hover:text-inherit")} />
    </article>
  );
}

/** The picture its page offers, or the site's initial when there is none or it can't load. */
function LinkTile({ link, site }: { link: SavedLink; site: string }) {
  const [state, setState] = useState<"loading" | "loaded" | "failed">("loading");
  const { preview } = link;
  // It may have failed for lack of a connection.
  useEffect(() => {
    if (state !== "failed") return;
    const retry = () => setState("loading");
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [state]);
  if (preview && state !== "failed") {
    return (
      <span className="block bg-muted" style={{ aspectRatio: Math.min(2, Math.max(1, preview.width / preview.height)) }}>
        <img
          src={linkPreviewUrl(link.id, preview)} alt="" loading="lazy" decoding="async"
          onLoad={() => setState("loaded")} onError={() => setState("failed")}
          // White behind it: many are logos on a transparent background.
          className={cn("size-full object-cover", state === "loaded" && "bg-white")}
        />
      </span>
    );
  }
  const color = projectColorVar(siteColor(site));
  return (
    <span
      aria-hidden="true" className="flex h-20 items-center justify-center text-4xl font-bold uppercase md:h-24"
      style={{ color, background: `color-mix(in srgb, ${color} 20%, var(--app-surface))` }}
    >
      {site.charAt(0)}
    </span>
  );
}

function LinkCard({ link }: { link: SavedLink }) {
  const locale = useLocale();
  const colors = useTagColors(link.projectId);
  const site = siteOf(link.url);
  const { hostname, pathname } = new URL(link.url);
  const untitled = link.title === hostname;
  return (
    <article className={cn(card, "bg-[var(--app-surface)] md:border")}>
      <LinkTile key={link.preview?.id ?? "none"} link={link} site={site} />
      <div className="flex min-w-0 flex-col gap-0.5 px-3.5 py-3">
        <h3 className="line-clamp-3 text-sm leading-snug font-semibold [overflow-wrap:anywhere]">
          <a href={link.url} target="_blank" rel="noopener noreferrer" title={link.url} aria-label={`${t("links.open", locale)}: ${link.title}`} className={cn(cardTarget, "text-inherit no-underline")}>
            {untitled ? site : link.title}
          </a>
        </h3>
        {(!untitled || pathname !== "/") && <p className="truncate text-xs text-muted-foreground">{untitled ? pathname : site}</p>}
        <TagPills tags={link.tags} colors={colors} size="sm" className="mt-1" />
      </div>
      <LinkMenu link={link} className={cn(cardMenu, overPicture)} />
    </article>
  );
}

function ImageCard({ image, onOpen }: { image: SavedImage; onOpen: () => void }) {
  const locale = useLocale();
  // Very long or very wide pictures are cropped here; opening one shows it whole.
  const ratio = Math.min(2, Math.max(0.6, image.width / image.height));
  return (
    <button
      type="button" onClick={onOpen} aria-label={image.caption ?? t("images.untitled", locale)} title={image.caption ?? undefined}
      className={cn(card, "bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring active:opacity-80")} style={{ aspectRatio: ratio }}
    >
      <img src={imageThumbnailUrl(image)} alt="" loading="lazy" decoding="async" className="absolute inset-0 size-full object-cover" />
    </button>
  );
}

function NextTask({ task, onCheck }: { task: Task; onCheck: (done: boolean) => void }) {
  const locale = useLocale();
  const due = task.dueDate ? formatDueDateTime(task.dueDate, task.dueTime, locale) : null;
  const priority = task.priority === 0 ? null : t(task.priority === 3 ? "prio.high" : task.priority === 2 ? "prio.medium" : "prio.low", locale);
  return (
    // Focusable so the focus has somewhere to go when the row before it is checked and leaves.
    <li tabIndex={-1} data-task-id={task.id} className="flex min-w-0 items-start rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">
      <span className="-my-0.5 -ml-2 flex shrink-0 p-2">
        <Checkbox
          checked={task.done} onCheckedChange={(checked) => onCheck(checked === true)}
          aria-label={priority ? `${task.title} (${t("prio.label", locale)}: ${priority})` : task.title}
          className="size-5 rounded-full md:size-[18px] md:rounded-sm"
        >
          <CheckboxIndicator />
        </Checkbox>
      </span>
      <button
        type="button" onClick={() => actions.selectTask(task.id)}
        className="flex min-w-0 flex-1 flex-col py-1.5 text-left outline-none focus-visible:underline"
      >
        <span className={cn("line-clamp-2 text-base leading-snug font-medium [overflow-wrap:anywhere] md:text-sm", task.done && "line-through opacity-50")}>{task.title}</span>
        {due && <span className={cn("text-xs text-muted-foreground", !task.done && due.tone === "overdue" && "font-medium text-destructive")}>{due.label}</span>}
      </button>
    </li>
  );
}

const NEXT_TASKS = 3;
/** How long a task checked here stays, crossed out, before the next one takes its place. */
const CHECKED_MS = 1500;

type TaskSummary = { tasks: readonly Task[]; onAll: () => void };

function TasksCard({ tasks, onAll }: TaskSummary) {
  const locale = useLocale();
  const [checked, setChecked] = useState<ReadonlySet<number>>(new Set());
  const focusFix = useFocusFixup(); // a checked task leaves on its own, without the page rendering
  const open = tasks.filter((task) => !task.done);
  const next = nextTasks(tasks.filter((task) => !task.done || checked.has(task.id)), NEXT_TASKS);

  function check(id: number, done: boolean) {
    actions.checkTask(id, done);
    if (!done) return;
    setChecked((prev) => new Set(prev).add(id));
    setTimeout(() => setChecked((prev) => new Set([...prev].filter((other) => other !== id))), CHECKED_MS);
  }

  return (
    <section {...focusFix} aria-label={t("project.tasks", locale)} className="flex flex-col gap-1 rounded-2xl bg-[var(--mural-tasks)] p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-semibold">{t("project.tasks", locale)}</h3>
        <button
          type="button" onClick={onAll}
          className="-my-2 -mr-2 rounded-lg px-2 py-2.5 text-sm font-medium text-[var(--mural-tasks-accent)] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {open.length > 0 ? tf("projectView.allTasks", { count: open.length }, locale) : t("projectView.allDone", locale)}
        </button>
      </div>
      {next.length > 0 ? (
        <ul aria-label={t("project.tasks", locale)}>
          {next.map((task) => <NextTask key={task.id} task={task} onCheck={(done) => check(task.id, done)} />)}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{t("task.allDone", locale)}</p>
      )}
    </section>
  );
}

type MuralCard = { key: string; span: number; node: ReactNode };

/** Cards of any height in columns. They keep their order in the page, for the keyboard and screen readers, and are placed by their measured size. */
function MuralGrid({ cards }: { cards: readonly MuralCard[] }) {
  const list = useRef<HTMLUListElement>(null);
  const [width, setWidth] = useState(0);
  const [heights, setHeights] = useState<readonly number[]>([]);
  const measure = useCallback(() => {
    const next = [...(list.current?.children ?? [])].map((item) => item.getBoundingClientRect().height);
    setHeights((prev) => (prev.length === next.length && prev.every((height, i) => height === next[i]) ? prev : next));
  }, []);
  useLayoutEffect(measure); // before painting, whatever changed

  const keys = cards.map((item) => item.key).join();
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(() => {
      setWidth(element.clientWidth);
      measure();
    });
    for (const observed of [element, ...element.children]) observer.observe(observed);
    return () => observer.disconnect();
  }, [keys, measure]);

  const columns = muralColumns(width);
  const gap = columns === 2 ? 10 : 14;
  const column = Math.max(0, (width - gap * (columns - 1)) / columns);
  const { placed, height } = muralLayout(cards.map((item, i) => ({ ...item, height: heights[i] ?? 0 })), columns, gap);
  return (
    <ul ref={list} className="relative" style={{ height }}>
      {placed.map((item) => (
        <li key={item.key} className="absolute" style={{ top: item.top, left: item.column * (column + gap), width: column * item.span + gap * (item.span - 1) }}>
          {item.node}
        </li>
      ))}
    </ul>
  );
}

/** A project's things on one wall: what to do next, then its images, notes and links, newest first. */
export function ProjectMural({ tasks, notes, links, images, taskSummary, onOpenImage }: {
  /** All the project's tasks, for the progress of its notes. */
  tasks: readonly Task[];
  notes: readonly NoteMeta[];
  links: readonly SavedLink[];
  images: readonly SavedImage[];
  /** What the tasks card shows, where there is one. */
  taskSummary?: TaskSummary;
  onOpenImage: (id: number) => void;
}) {
  const things = [
    ...notes.map((note) => ({ key: `note:${note.id}`, at: note.createdAt, node: <NoteCard note={note} tasks={tasks.filter((task) => task.noteId === note.id)} /> })),
    ...links.map((link) => ({ key: `link:${link.id}`, at: link.createdAt, node: <LinkCard link={link} /> })),
    ...images.map((image) => ({ key: `image:${image.id}`, at: image.createdAt, node: <ImageCard image={image} onOpen={() => onOpenImage(image.id)} /> })),
  ].sort((a, b) => b.at - a.at);
  const cards: MuralCard[] = things.map(({ key, node }) => ({ key, node, span: 1 }));
  if (taskSummary) cards.unshift({ key: "tasks", span: 2, node: <TasksCard {...taskSummary} /> });
  return <MuralGrid cards={cards} />;
}
