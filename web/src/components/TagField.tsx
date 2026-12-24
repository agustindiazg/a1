import { useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { Menu, MenuContent, MenuGroup, MenuGroupLabel, MenuItem, MenuItemIcon, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { CheckIcon, ChevronRightIcon, ListFilterIcon, PaletteIcon, PlusIcon, RotateCcwIcon, TagIcon, XIcon } from "lucide-react";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Button, buttonVariants } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { toast } from "@/components/ui/toaster";
import { api } from "@/lib/api";
import { t, tf, useLocale } from "@/lib/i18n";
import { projectColorKey, projectColorVar } from "@/lib/project-style";
import { actions, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import {
  cleanTag, tagColor, tagKey, TAG_COLORS, TAG_LIMIT, TAG_MAX_LENGTH, type TagColor, type TagColors, type TagEntity,
} from "../../../shared/tags.ts";

type Operation = (label: string, action: "add" | "remove") => void | Promise<void>;
type Scope = number | null | undefined;
/**
 * How the tags trigger sits among its neighbours, so it matches them:
 * - `chip`: a metadata pill next to Due date / Priority / Assignee (task detail, link form).
 * - `header`: the same pill under a title (note header); once there are tags, only their pills show.
 * - `row`: an inset grouped-card row with a value and chevron (mobile capture).
 */
export type TagVariant = "chip" | "header" | "row";

/**
 * Where a tag's color comes from: a project (`projectId`), your private notes and links (null), or
 * nowhere yet (undefined: default colors only).
 */
export function useTagColors(projectId: Scope): TagColors | undefined {
  const { projects, user } = useStore();
  if (projectId === undefined) return undefined;
  return projectId === null ? user?.tagColors : projects.get(projectId)?.tagColors;
}

/** A tag as a tinted pill in its color (Notion-style). */
export function TagPill({ tag, color, size = "md", className }: { tag: string; color: TagColor; size?: "sm" | "md"; className?: string }) {
  return (
    <span className={cn("tag-pill", size === "sm" && "tag-pill-sm", className)} style={{ "--tag": projectColorVar(color) } as CSSProperties}>
      <span className="truncate">{tag}</span>
    </span>
  );
}

/** A small dot in a tag's color, where a menu item would have an icon. */
export function TagDot({ color, className }: { color: TagColor; className?: string }) {
  return <span aria-hidden="true" className={cn("inline-block size-2.5 shrink-0 rounded-full", className)} style={{ background: projectColorVar(color) }} />;
}

/** A row of tag pills (they wrap), or nothing. */
export function TagPills({ tags, colors, size, className }: { tags?: readonly string[]; colors: TagColors | undefined; size?: "sm" | "md"; className?: string }) {
  if (!tags?.length) return null;
  return (
    <span className={cn("flex min-w-0 flex-wrap gap-1", className)}>
      {tags.map((tag) => <TagPill key={tagKey(tag)} tag={tag} color={tagColor(tag, colors)} size={size} />)}
    </span>
  );
}

/** Read-only tags of something in a project (or private, with null). */
export function TagLabels({ tags, projectId }: { tags?: readonly string[]; projectId: number | null }) {
  const colors = useTagColors(projectId);
  if (!tags?.length) return null;
  return <TagPills tags={tags} colors={colors} className="gap-1.5" />;
}

function TagTrigger({ variant, tags, colors }: { variant: TagVariant; tags: readonly string[]; colors: TagColors | undefined }) {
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
          {tags.length ? (
            <TagPills tags={tags} colors={colors} className="flex-nowrap justify-end overflow-hidden" />
          ) : (
            <span className="truncate font-normal text-muted-foreground">{t("tags.none", locale)}</span>
          )}
          <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/50" />
        </span>
      </MenuTrigger>
    );
  }

  return (
    <MenuTrigger
      aria-label={label}
      className={
        variant === "header" && tags.length
          ? "inline-flex h-auto max-w-full items-center rounded-md border-0 bg-transparent p-0 outline-offset-2 hover:bg-transparent hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
          : cn("task-detail-chip", tags.length ? "task-detail-chip-filled max-w-full" : "task-detail-chip-empty")
      }
    >
      {(variant === "chip" || !tags.length) && <TagIcon aria-hidden="true" className="size-3.5 shrink-0" />}
      {tags.length ? (
        <TagPills tags={tags} colors={colors} size="sm" className="max-w-[260px] flex-nowrap overflow-hidden" />
      ) : (
        <span className="truncate">{t("tags.label", locale)}</span>
      )}
    </MenuTrigger>
  );
}

/** Same shape as the Due date chip: a menu of the tags already in use (checked when applied), then "New tag…" asks for a name and a color. */
function TagField({ tags, projectId, change, variant }: { tags: readonly string[]; projectId: Scope; change: Operation; variant: TagVariant }) {
  const locale = useLocale();
  const [available, setAvailable] = useState<{ scope: Scope; labels: string[] }>();
  const [creating, setCreating] = useState(false);
  const [coloring, setColoring] = useState(false);
  const colors = useTagColors(projectId);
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
    } else if (value === "colors") {
      setColoring(true);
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

  async function create(name: string, color: TagColor | null) {
    const label = cleanTag(name);
    if (!label) throw new Error(t("tags.invalid", locale));
    // Typing an existing tag in another case reuses its spelling.
    const tag = others.find((value) => tagKey(value) === tagKey(label)) ?? label;
    if (!selected.has(tagKey(label))) {
      if (full) throw new Error(t("tags.full", locale));
      try {
        await change(tag, "add");
      } catch {
        throw new Error(t("tags.error", locale));
      }
    }
    if (color === null || projectId === undefined) return;
    try {
      await saveTagColor(projectId, tag, color);
    } catch {
      toast.error(t("tags.colorError", locale)); // The tag is there; only its color didn't stick.
    }
  }

  const menu = (
    <Menu presentation="auto" onAction={(value) => void handleAction(value)} onOpenChange={(open) => { if (open) loadOptions(); }}>
      <TagTrigger variant={variant} tags={tags} colors={colors} />
      <MenuContent align="start" collisionPadding={8} className="max-h-[22rem] overflow-y-auto">
        {options.map((tag, index) => {
          const on = selected.has(tagKey(tag));
          return (
            <MenuItem key={tagKey(tag)} value={`tag:${index}`} label={tag} className="gap-2"
              aria-label={on ? tf("tags.remove", { tag }, locale) : tag}>
              <MenuItemIcon>
                <TagDot color={tagColor(tag, colors)} />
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
        {projectId !== undefined && options.length > 0 && (
          <MenuItem value="colors">
            <MenuItemIcon>
              <PaletteIcon />
            </MenuItemIcon>
            {t("tags.colors", locale)}
          </MenuItem>
        )}
      </MenuContent>
    </Menu>
  );

  return (
    <>
      {menu}
      <NewTagDialog open={creating} onOpenChange={setCreating} projectId={projectId} onSubmit={create} />
      {projectId !== undefined && <TagColorsDialog open={coloring} onOpenChange={setColoring} projectId={projectId} tags={options} />}
    </>
  );
}

/** Picks a tag's color where it lives; the server tells everyone (a project event, or your "me"). */
async function saveTagColor(projectId: number | null, tag: string, color: TagColor | null): Promise<void> {
  const path = projectId === null ? "/api/me/tag-colors" : `/api/projects/${projectId}/tag-colors`;
  await api("PATCH", path, { tag, color });
}

/**
 * The colors of a place's tags, like Notion's option list: each tag with the palette beside it. A
 * tag with no color picked shows its default one; "Reset" goes back to it.
 */
export function TagColorsDialog({ open, onOpenChange, projectId, tags }: { open: boolean; onOpenChange: (open: boolean) => void; projectId: number | null; tags: readonly string[] }) {
  const locale = useLocale();
  const saved = useTagColors(projectId);
  // Picks show at once; the server's echo (or an error) settles them.
  const [pending, setPending] = useState<Record<string, TagColor | null>>({});

  async function pick(tag: string, color: TagColor | null) {
    const key = tagKey(tag);
    setPending((p) => ({ ...p, [key]: color }));
    try {
      await saveTagColor(projectId, tag, color);
    } catch {
      toast.error(t("tags.colorError", locale));
    } finally {
      setPending((p) => {
        const { [key]: _, ...rest } = p;
        return rest;
      });
    }
  }

  return (
    <ResponsiveSheet open={open} onOpenChange={onOpenChange} title={t("tags.colors", locale)} dialogClassName="max-w-md">
      <ul className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto">
        {tags.map((tag) => {
          const key = tagKey(tag);
          const custom = key in pending ? pending[key] ?? undefined : saved?.[key];
          const current = custom ?? tagColor(tag, undefined);
          return (
            <li key={key} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-lg px-1 py-1.5">
              <TagPill tag={tag} color={current} className="max-w-[45%]" />
              <TagSwatches label={tf("tags.colorOf", { tag }, locale)} current={current} onPick={(color) => void pick(tag, color)}>
                <button
                  type="button"
                  disabled={custom === undefined}
                  aria-label={tf("tags.colorReset", { tag }, locale)}
                  title={t("tags.colorDefault", locale)}
                  onClick={() => void pick(tag, null)}
                  className="ml-0.5 inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:text-foreground disabled:opacity-30"
                >
                  <RotateCcwIcon aria-hidden="true" className="size-3.5" />
                </button>
              </TagSwatches>
            </li>
          );
        })}
      </ul>
    </ResponsiveSheet>
  );
}

/** The palette as a radio group of round swatches; `children` go after the last one. */
function TagSwatches({ label, current, onPick, children }: { label: string; current: TagColor; onPick: (color: TagColor) => void; children?: ReactNode }) {
  const locale = useLocale();
  return (
    <span role="radiogroup" aria-label={label} className="flex items-center gap-1">
      {TAG_COLORS.map((color) => (
        <button
          key={color}
          type="button"
          role="radio"
          aria-checked={current === color}
          aria-label={t(projectColorKey[color], locale)}
          title={t(projectColorKey[color], locale)}
          onClick={() => onPick(color)}
          className={cn(
            "inline-flex size-6 items-center justify-center rounded-full outline-offset-2 transition-transform active:scale-90",
            current === color && "ring-2 ring-foreground/70 ring-offset-2 ring-offset-background",
          )}
          style={{ background: projectColorVar(color) }}
        />
      ))}
      {children}
    </span>
  );
}

/**
 * "New tag": its name and, like Notion, its color, previewed as a pill while typing. The color stays at the
 * tag's current one (its default, or the one already picked where it lives) unless a swatch is clicked;
 * without a place (`projectId` undefined) there is nowhere to keep a color, so only the name is asked.
 */
function NewTagDialog({ open, onOpenChange, projectId, onSubmit }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: Scope;
  onSubmit: (name: string, color: TagColor | null) => Promise<void>;
}) {
  const locale = useLocale();
  const colors = useTagColors(projectId);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<TagColor | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const label = cleanTag(name);
  const current = picked ?? tagColor(label, colors);

  function handleOpenChange(next: boolean) {
    onOpenChange(next);
    if (!next) return;
    setName("");
    setPicked(null);
    setError("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // React bubbles submit through portals; keep it from reaching a form this dialog was opened from.
    event.stopPropagation();
    if (!label) return;
    setPending(true);
    try {
      await onSubmit(label, picked);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("tags.error", locale));
    } finally {
      setPending(false);
    }
  }

  return (
    <ResponsiveSheet open={open} onOpenChange={handleOpenChange} title={t("tags.newTitle", locale)} closeLabel={t("common.cancel", locale)} footer={null}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field name="name">
          <FieldLabel className="sr-only">{t("tags.label", locale)}</FieldLabel>
          <Input
            value={name}
            onChange={(event) => { setName(event.target.value); setError(""); }}
            required
            maxLength={TAG_MAX_LENGTH}
            placeholder={t("tags.placeholder", locale)}
            autoComplete="off"
            className="h-11 rounded-xl bg-[var(--app-surface)] text-base md:h-9 md:rounded-md md:bg-background md:text-sm"
          />
        </Field>
        {projectId !== undefined && (
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <TagPill tag={label || t("tags.newTitle", locale)} color={current} className={cn("max-w-[45%]", !label && "opacity-60")} />
            <TagSwatches label={t("tags.color", locale)} current={current} onPick={setPicked} />
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" className="hidden sm:inline-flex" onClick={() => onOpenChange(false)}>
            {t("common.cancel", locale)}
          </Button>
          <Button type="submit" disabled={pending || !label} focusableWhenDisabled className="h-11 rounded-xl md:h-9 md:rounded-md">
            {t("tags.create", locale)}
          </Button>
        </div>
      </form>
    </ResponsiveSheet>
  );
}

export function DraftTags({ tags, onChange, projectId, variant = "chip" }: { tags: string[]; onChange: (tags: string[]) => void; projectId?: Scope; variant?: TagVariant }) {
  return <TagField variant={variant} tags={tags} projectId={projectId} change={(tag, action) => onChange(action === "add" ? [...tags, tag] : tags.filter((value) => tagKey(value) !== tagKey(tag)))} />;
}

export function EntityTags({ entity, id, tags = [], projectId, variant = "chip" }: { entity: TagEntity; id: number; tags?: string[]; projectId: number | null; variant?: TagVariant }) {
  if (id <= 0) return <TagLabels tags={tags} projectId={projectId} />;
  return <TagField key={`${entity}:${id}`} variant={variant} tags={tags} projectId={projectId} change={async (tag, action) => {
    await api("PATCH", `/api/${entity}/${id}/tags`, { tag, action });
    if (entity === "links") actions.invalidateLinks();
  }} />;
}

/** Menu value for a tag filter item (`tagKey`), for "clear", and for "Tag colors…". */
export const TAG_FILTER_PREFIX = "tag:";
export const TAG_FILTER_CLEAR = "tag:*";
export const TAG_FILTER_COLORS = "tag:#colors";

/** Applies a menu action from `TagFilterItems`; returns false when the value isn't a tag filter action. */
export function handleTagFilterAction(value: string, active: string | null, onChange: (key: string | null) => void, onEditColors?: () => void): boolean {
  if (value === TAG_FILTER_COLORS) {
    onEditColors?.();
    return true;
  }
  if (value === TAG_FILTER_CLEAR) {
    onChange(null);
    return true;
  }
  if (!value.startsWith(TAG_FILTER_PREFIX)) return false;
  const key = value.slice(TAG_FILTER_PREFIX.length);
  onChange(active === key ? null : key);
  return true;
}

/**
 * "Filter by tag" inside a filter menu: one item per tag (✓ on the active one), "Clear filter", and
 * "Tag colors…" when `colorsOf` names the place the tags live in.
 */
export function TagFilterItems({ tags, active, colorsOf }: { tags: readonly string[]; active: string | null; colorsOf?: number | null }) {
  const locale = useLocale();
  const colors = useTagColors(colorsOf);
  if (!tags.length) return null;
  return (
    <MenuGroup>
      <MenuGroupLabel className="text-[0.6875rem] font-medium tracking-wide uppercase">{t("tags.filter", locale)}</MenuGroupLabel>
      {tags.map((tag) => {
        const key = tagKey(tag);
        return (
          <MenuItem key={key} value={`${TAG_FILTER_PREFIX}${key}`} label={tag} className="gap-2">
            <MenuItemIcon><TagDot color={tagColor(tag, colors)} /></MenuItemIcon>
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
      {colorsOf !== undefined && (
        <MenuItem value={TAG_FILTER_COLORS}>
          <MenuItemIcon><PaletteIcon /></MenuItemIcon>
          {t("tags.colors", locale)}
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
export function TagFilterBanner({ tags, active, onClear, projectId }: { tags: readonly string[]; active: string | null; onClear: () => void; projectId?: number | null }) {
  const locale = useLocale();
  const colors = useTagColors(projectId);
  const tag = active === null ? undefined : tags.find((value) => tagKey(value) === active);
  if (!tag) return null;
  return (
    <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--app-surface)] px-3.5 py-2 text-xs md:rounded-lg md:border md:bg-muted/40">
      <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <TagIcon aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="shrink-0">{t("tags.showing", locale)}</span>
        <TagPill tag={tag} color={tagColor(tag, colors)} size="sm" className="min-w-0" />
      </span>
      <button type="button" className="inline-flex shrink-0 items-center gap-1 font-medium text-[var(--app-tint)]" onClick={onClear}>
        <XIcon className="size-3.5" />
        {t("task.clearFilter", locale)}
      </button>
    </div>
  );
}
