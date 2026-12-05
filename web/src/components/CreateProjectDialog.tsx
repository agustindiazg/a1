import { DraftTags } from "@/components/TagField";
import { useState, type FormEvent } from "react";
import { Input } from "@ui-sdk/react/input";
import { BanIcon, CheckIcon, ListIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { t, useLocale } from "@/lib/i18n";
import { PROJECT_EMOJIS, projectColorKey, projectColorVar, parseProjectIcon } from "@/lib/project-style";
import { actions } from "@/lib/store";
import { cn } from "@/lib/utils";
import { PROJECT_COLORS, type ProjectColor } from "../../../shared/types.ts";

const QUICK_EMOJIS = PROJECT_EMOJIS.slice(0, 24);

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: () => void;
};

/**
 * Responsive "New project" dialog (desktop) / bottom drawer (mobile) with live icon/color preview,
 * color swatches, and quick emoji picker — matching the native Apple CreateProjectSheet.
 */
export function CreateProjectDialog({ open, onOpenChange, onCreated }: Props) {
  const locale = useLocale();
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<string | null>(null);
  const [customEmoji, setCustomEmoji] = useState("");
  const [emojiError, setEmojiError] = useState("");
  const [color, setColor] = useState<ProjectColor | null>(null);
  const [error, setError] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [pending, setPending] = useState(false);

  function reset() {
    setName("");
    setTags([]);
    setIcon(null);
    setCustomEmoji("");
    setEmojiError("");
    setColor(null);
    setError("");
    setPending(false);
  }

  function handleOpenChange(next: boolean) {
    onOpenChange(next);
    if (!next) reset();
  }

  function handleCustomEmojiChange(raw: string) {
    setCustomEmoji(raw);
    setEmojiError("");
    const trimmed = raw.trim();
    if (!trimmed) {
      setIcon(null);
      return;
    }
    const parsed = parseProjectIcon(trimmed);
    if (parsed) {
      setIcon(parsed);
    } else {
      setEmojiError(t("projectSettings.notEmoji", locale));
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || pending) return;
    if (customEmoji.trim() && !parseProjectIcon(customEmoji)) {
      setEmojiError(t("projectSettings.notEmoji", locale));
      return;
    }
    setPending(true);
    setError("");
    try {
      await actions.createProject(trimmed, { icon, color, tags });
      handleOpenChange(false);
      onCreated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.saveError", locale));
      setPending(false);
    }
  }

  const accentBg = color ? projectColorVar(color) : "var(--app-tint)";

  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={handleOpenChange}
      title={t("nav.newProject", locale)}
      closeLabel={t("common.cancel", locale)}
      dialogClassName="max-w-md gap-5"
      footer={null}
    >
      <form key={String(open)} onSubmit={handleSubmit} className="flex flex-col gap-5">
        {/* Hero live preview + centered project name */}
        <div className="flex flex-col items-center gap-3.5 pt-1">
          <div
            aria-hidden="true"
            className="flex size-16 items-center justify-center rounded-full shadow-sm transition-colors duration-150"
            style={
              icon
                ? {
                    background: color ? `color-mix(in srgb, ${accentBg} 18%, transparent)` : "var(--color-muted)",
                  }
                : { background: accentBg, color: "#ffffff" }
            }
          >
            {icon ? (
              <span className="text-[30px] leading-none">{icon}</span>
            ) : (
              <ListIcon className="size-7 stroke-[2.2]" />
            )}
          </div>

          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            placeholder={t("projectSettings.namePlaceholder", locale)}
            aria-label={t("projectSettings.name", locale)}
            required
            maxLength={100}
            autoComplete="off"
            className="h-11 w-full rounded-xl bg-[var(--app-surface)] text-center text-base font-semibold md:h-10 md:rounded-lg md:bg-muted/45 md:text-[15px]"
          />
        </div>

        {/* Color swatches */}
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {t("projectSettings.color", locale)}
          </span>
          <div className="flex items-center justify-between gap-1.5 rounded-xl bg-[var(--app-surface)] p-2.5 md:rounded-lg md:border md:bg-muted/25">
            <button
              type="button"
              aria-label={t("projectSettings.noColor", locale)}
              aria-pressed={color === null}
              onClick={() => setColor(null)}
              className={cn(
                "inline-flex size-7 items-center justify-center rounded-full border bg-muted text-muted-foreground transition-transform active:scale-90",
                color === null && "ring-2 ring-foreground ring-offset-2 ring-offset-background",
              )}
            >
              <BanIcon aria-hidden="true" className="size-3.5" />
            </button>
            {PROJECT_COLORS.map((c) => {
              const selected = color === c;
              return (
                <button
                  key={c}
                  type="button"
                  aria-label={t(projectColorKey[c], locale)}
                  aria-pressed={selected}
                  onClick={() => setColor(c)}
                  className={cn(
                    "inline-flex size-7 items-center justify-center rounded-full text-white transition-transform active:scale-90",
                    selected && "ring-2 ring-foreground ring-offset-2 ring-offset-background",
                  )}
                  style={{ background: projectColorVar(c) }}
                >
                  {selected && <CheckIcon aria-hidden="true" className="size-3.5 stroke-[2.8]" />}
                </button>
              );
            })}
          </div>
        </div>

        {/* Curated emoji grid + custom emoji input */}
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            {t("projectSettings.icon", locale)}
          </span>
          <div className="flex flex-col gap-3 rounded-xl bg-[var(--app-surface)] p-3 md:rounded-lg md:border md:bg-muted/25">
            <div className="grid grid-cols-8 gap-1.5">
              {QUICK_EMOJIS.map((emoji) => {
                const selected = icon === emoji;
                return (
                  <button
                    key={emoji}
                    type="button"
                    aria-label={emoji}
                    aria-pressed={selected}
                    onClick={() => {
                      const next = selected ? null : emoji;
                      setIcon(next);
                      setCustomEmoji(next ?? "");
                      setEmojiError("");
                    }}
                    className={cn(
                      "inline-flex size-9 items-center justify-center rounded-full text-lg transition-colors hover:bg-muted active:scale-90",
                      selected && "bg-[var(--app-accent-soft)] ring-1.5 ring-[var(--app-tint)]",
                    )}
                  >
                    {emoji}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 border-t pt-2.5">
              <span className="text-xs text-muted-foreground">{t("projectSettings.otherEmoji", locale)}</span>
              <Input
                value={customEmoji}
                onChange={(e) => handleCustomEmojiChange(e.currentTarget.value)}
                placeholder="🥑"
                aria-label={t("projectSettings.pasteEmoji", locale)}
                maxLength={16}
                autoComplete="off"
                className="ml-auto h-8 w-20 rounded-lg bg-background text-center text-base"
              />
              {icon && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("projectSettings.removeIcon", locale)}
                  onClick={() => {
                    setIcon(null);
                    setCustomEmoji("");
                    setEmojiError("");
                  }}
                  className="size-7 text-muted-foreground hover:text-foreground"
                >
                  <XIcon className="size-3.5" />
                </Button>
              )}
            </div>
            {emojiError && (
              <p role="alert" className="text-xs text-destructive">
                {emojiError}
              </p>
            )}
          </div>
        </div>

        <DraftTags variant="field" tags={tags} onChange={setTags} />
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" className="hidden sm:inline-flex" onClick={() => handleOpenChange(false)}>
            {t("common.cancel", locale)}
          </Button>
          <Button
            type="submit"
            disabled={pending || !name.trim()}
            focusableWhenDisabled
            className="h-11 rounded-xl md:h-9 md:rounded-md"
          >
            {t("nav.createProject", locale)}
          </Button>
        </div>
      </form>
    </ResponsiveSheet>
  );
}
