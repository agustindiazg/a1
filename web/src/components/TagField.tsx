import { useState } from "react";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuItemIcon, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, ListFilterIcon, PlusIcon, TagIcon, XIcon } from "lucide-react";
import { NameDialog } from "@/components/NameDialog";
import { buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { api } from "@/lib/api";
import { t, tf, useLocale } from "@/lib/i18n";
import { actions } from "@/lib/store";
import { cn } from "@/lib/utils";
import { cleanTag, tagKey, TAG_LIMIT, TAG_MAX_LENGTH, type TagEntity } from "../../../shared/tags.ts";

type Operation = (label: string, action: "add" | "remove") => void | Promise<void>;
type Scope = number | null | undefined;
/**
 * How the tags trigger sits among its neighbours, so it matches them:
 * - `chip`: a metadata pill next to Due date / Priority / Assignee (task detail, note header).
 * - `row`: an inset grouped-card row with a value and chevron (mobile capture).
 * - `field`: a labelled outline control in a settings form (project dialogs).
 */
export type TagVariant = "chip" | "row" | "field";

/** Read-only tags, styled like the filled metadata chips. */
export function TagLabels({ tags }: { tags?: readonly string[] }) {
  if (!tags?.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {tags.map((tag) => (
        <span key={tagKey(tag)} className="task-detail-chip task-detail-chip-static max-w-full">
          <TagIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate">{tag}</span>
        </span>
      ))}
    </div>
  );
}

function TagTrigger({ variant, tags }: { variant: TagVariant; tags: readonly string[] }) {
  const locale = useLocale();
  const summary = tags.join(", ");
  const label = tags.length ? `${t("tags.label", locale)}: ${summary}` : t("tags.label", locale);

  if (variant === "row") {
    return (
      <MenuTrigger
        aria-label={label}
        className="flex h-auto min-h-[50px] w-full items-center justify-between gap-3 rounded-none border-0 bg-transparent px-4 py-2.5 text-left font-normal whitespace-normal shadow-none hover:bg-transparent active:bg-muted/40 md:hover:bg-muted/40"
      >
        <span className="inline-flex shrink-0 items-center gap-2 text-[15px] text-muted-foreground">
          <TagIcon aria-hidden="true" className="size-4" />
          {t("tags.label", locale)}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-[15px] font-medium text-foreground">
          <span className={cn("truncate", !tags.length && "font-normal text-muted-foreground")}>
            {tags.length ? summary : t("tags.none", locale)}
          </span>
          <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/50" />
        </span>
      </MenuTrigger>
    );
  }

  if (variant === "field") {
    return (
      <MenuTrigger
        aria-label={label}
        className={buttonVariants({ variant: "outline", className: "h-9 w-full min-w-0 justify-start gap-2 px-2.5" })}
      >
        <TagIcon aria-hidden="true" className="text-muted-foreground" />
        <span className={cn("min-w-0 truncate text-sm", !tags.length && "text-muted-foreground")}>
          {tags.length ? summary : t("tags.none", locale)}
        </span>
        <ChevronDownIcon aria-hidden="true" className="ml-auto text-muted-foreground" />
      </MenuTrigger>
    );
  }

  return (
    <MenuTrigger
      aria-label={label}
      className={cn("task-detail-chip", tags.length ? "task-detail-chip-filled" : "task-detail-chip-empty")}
    >
      <TagIcon aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="max-w-[180px] truncate">{tags.length ? summary : t("tags.label", locale)}</span>
    </MenuTrigger>
  );
}

/** Same shape as the Due date chip: a menu of the tags already in use (checked when applied), then "New tag…" opens a dialog. */
function TagField({ tags, projectId, change, variant }: { tags: readonly string[]; projectId: Scope; change: Operation; variant: TagVariant }) {
  const locale = useLocale();
  const [available, setAvailable] = useState<{ scope: Scope; labels: string[] }>();
  const [creating, setCreating] = useState(false);
  const selected = new Set(tags.map(tagKey));
  const full = tags.length >= TAG_LIMIT;

  // Applied tags first (in their order), then the rest of the scope's tags alphabetically.
  const others = (available && available.scope === projectId ? available.labels : [])
    .filter((tag) => !selected.has(tagKey(tag)))
    .sort((a, b) => a.localeCompare(b, locale));
  const options = [...tags, ...others];

  function loadOptions() {
    if (projectId === undefined) return;
    const query = projectId === null ? "" : `?projectId=${projectId}`;
    void api<string[]>("GET", `/api/tag-suggestions${query}`)
      .then((labels) => setAvailable({ scope: projectId, labels }))
      .catch(() => {}); // Without suggestions the menu still lists applied tags and "New tag…".
  }

  async function run(value: string, action: "add" | "remove") {
    try {
      await change(value, action);
    } catch {
      toast.error(t("tags.error", locale));
    }
  }

  async function handleAction(value: string) {
    if (value === "new") {
      setCreating(true);
    } else if (value === "clear") {
      for (const tag of tags) await run(tag, "remove");
    } else if (value.startsWith("tag:")) {
      const tag = options[Number(value.slice(4))];
      if (tag === undefined) return;
      if (selected.has(tagKey(tag))) await run(tag, "remove");
      else if (full) toast.error(t("tags.full", locale));
      else await run(tag, "add");
    }
  }

  async function create(name: string) {
    const label = cleanTag(name);
    if (!label) throw new Error(t("tags.invalid", locale));
    if (selected.has(tagKey(label))) return;
    if (full) throw new Error(t("tags.full", locale));
    const existing = others.find((tag) => tagKey(tag) === tagKey(label));
    try {
      await change(existing ?? label, "add");
    } catch {
      throw new Error(t("tags.error", locale));
    }
  }

  const menu = (
    <Menu presentation="auto" onAction={(value) => void handleAction(value)} onOpenChange={(open) => { if (open) loadOptions(); }}>
      <TagTrigger variant={variant} tags={tags} />
      <MenuContent align="start" collisionPadding={8} className="max-h-[22rem] overflow-y-auto">
        {options.map((tag, index) => {
          const on = selected.has(tagKey(tag));
          return (
            <MenuItem key={tagKey(tag)} value={`tag:${index}`} label={tag} className="gap-2"
              aria-label={on ? tf("tags.remove", { tag }, locale) : tag}>
              <MenuItemIcon>
                <TagIcon />
              </MenuItemIcon>
              <span className="truncate">{tag}</span>
              {on && <CheckIcon aria-hidden="true" className="ml-auto size-3.5 text-muted-foreground" />}
            </MenuItem>
          );
        })}
        {options.length > 0 && <MenuSeparator />}
        <MenuItem value="new">
          <MenuItemIcon>
            <PlusIcon />
          </MenuItemIcon>
          {t("tags.new", locale)}
        </MenuItem>
        {tags.length > 0 && (
          <MenuItem value="clear">
            <MenuItemIcon>
              <XIcon />
            </MenuItemIcon>
            {t("tags.clear", locale)}
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );

  return (
    <>
      {variant === "field" ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">{t("tags.label", locale)}</span>
          {menu}
        </div>
      ) : menu}
      <NameDialog
        open={creating}
        onOpenChange={setCreating}
        title={t("tags.newTitle", locale)}
        submitLabel={t("tags.create", locale)}
        fieldLabel={t("tags.label", locale)}
        placeholder={t("tags.placeholder", locale)}
        maxLength={TAG_MAX_LENGTH}
        onSubmit={create}
      />
    </>
  );
}

export function DraftTags({ tags, onChange, projectId, variant = "chip" }: { tags: string[]; onChange: (tags: string[]) => void; projectId?: Scope; variant?: TagVariant }) {
  return <TagField variant={variant} tags={tags} projectId={projectId} change={(tag, action) => onChange(action === "add" ? [...tags, tag] : tags.filter((value) => tagKey(value) !== tagKey(tag)))} />;
}

export function EntityTags({ entity, id, tags = [], projectId, variant = "chip" }: { entity: TagEntity; id: number; tags?: string[]; projectId: number | null; variant?: TagVariant }) {
  if (id <= 0) return <TagLabels tags={tags} />;
  return <TagField key={`${entity}:${id}`} variant={variant} tags={tags} projectId={projectId} change={async (tag, action) => {
    await api("PATCH", `/api/${entity}/${id}/tags`, { tag, action });
    if (entity === "links") actions.invalidateLinks();
  }} />;
}

/** Menu value for a tag filter item (`tagKey`), and for "clear". */
export const TAG_FILTER_PREFIX = "tag:";
export const TAG_FILTER_CLEAR = "tag:*";

/** Applies a menu action from `TagFilterItems`; returns false when the value isn't a tag filter action. */
export function handleTagFilterAction(value: string, active: string | null, onChange: (key: string | null) => void): boolean {
  if (value === TAG_FILTER_CLEAR) {
    onChange(null);
    return true;
  }
  if (!value.startsWith(TAG_FILTER_PREFIX)) return false;
  const key = value.slice(TAG_FILTER_PREFIX.length);
  onChange(active === key ? null : key);
  return true;
}

/** "Filter by tag" inside a filter menu: one item per tag (✓ on the active one), then "Clear filter". */
export function TagFilterItems({ tags, active }: { tags: readonly string[]; active: string | null }) {
  const locale = useLocale();
  if (!tags.length) return null;
  return (
    <MenuGroup>
      <MenuGroupLabel className="text-[0.6875rem] font-medium tracking-wide uppercase">{t("tags.filter", locale)}</MenuGroupLabel>
      {tags.map((tag) => {
        const key = tagKey(tag);
        return (
          <MenuItem key={key} value={`${TAG_FILTER_PREFIX}${key}`} label={tag} className="gap-2">
            <MenuItemIcon><TagIcon /></MenuItemIcon>
            <span className="truncate">{tag}</span>
            {active === key && <CheckIcon aria-hidden="true" className="ml-auto size-3.5 text-muted-foreground" />}
          </MenuItem>
        );
      })}
      {active !== null && (
        <MenuItem value={TAG_FILTER_CLEAR}>
          <MenuItemIcon><XIcon /></MenuItemIcon>
          {t("task.clearFilter", locale)}
        </MenuItem>
      )}
    </MenuGroup>
  );
}

/** A filter menu with only tags, for lists that have no sort options (the projects home). */
export function TagFilterMenu({ tags, active, onChange, className }: { tags: readonly string[]; active: string | null; onChange: (key: string | null) => void; className?: string }) {
  const locale = useLocale();
  if (!tags.length) return null;
  return (
    <Menu presentation="auto" onAction={(value) => void handleTagFilterAction(value, active, onChange)}>
      <MenuTrigger
        aria-label={t("tags.filter", locale)}
        title={t("tags.filter", locale)}
        className={className ?? buttonVariants({
          variant: active ? "outline" : "ghost",
          size: active ? "sm" : "icon-sm",
          className: active ? "h-8 gap-1.5 text-xs" : "text-muted-foreground",
        })}
      >
        <ListFilterIcon aria-hidden="true" className="size-3.5" />
        {active && !className && <span className="max-w-[140px] truncate">{tags.find((tag) => tagKey(tag) === active)}</span>}
      </MenuTrigger>
      <MenuContent align="end" collisionPadding={8} className="max-h-[22rem] overflow-y-auto">
        <TagFilterItems tags={tags} active={active} />
      </MenuContent>
    </Menu>
  );
}

/** Shown while a tag filter is on, like the assignee filter's banner: what's filtered, and "Clear filter". */
export function TagFilterBanner({ tags, active, onClear }: { tags: readonly string[]; active: string | null; onClear: () => void }) {
  const locale = useLocale();
  const tag = active === null ? undefined : tags.find((value) => tagKey(value) === active);
  if (!tag) return null;
  return (
    <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--app-surface)] px-3.5 py-2 text-xs md:rounded-lg md:border md:bg-muted/40">
      <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <TagIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="truncate">{t("tags.showing", locale)} <span className="font-medium text-foreground">{tag}</span></span>
      </span>
      <button type="button" className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--app-tint)]" onClick={onClear}>
        <XIcon className="size-3.5" />
        {t("task.clearFilter", locale)}
      </button>
    </div>
  );
}
