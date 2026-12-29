import { useEffect, useRef } from "react";
import { CheckIcon, MessageSquarePlusIcon } from "lucide-react";
import type { CommentModeNotice } from "@/components/useCommentMode";
import { buttonVariants } from "@/components/ui/button";
import { t, useLocale, type I18nKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** The header toggle for comment mode: filled with the tint while it's on. */
export function CommentModeButton({ on, onToggle, className }: { on: boolean; onToggle: () => void; className?: string }) {
  const locale = useLocale();
  return (
    <button
      type="button"
      aria-label={t("noteComments.mode", locale)}
      aria-pressed={on}
      title={t(on ? "noteComments.modeLeave" : "noteComments.modeEnter", locale)}
      data-comment-mode-toggle=""
      onClick={onToggle}
      className={cn(
        buttonVariants({ variant: "ghost", size: "sm" }),
        "inline-flex size-8 items-center justify-center px-0 text-muted-foreground",
        on && "bg-[var(--app-tint,#2563eb)] text-[var(--app-tint-foreground,#fff)] hover:bg-[var(--app-tint,#2563eb)] hover:text-[var(--app-tint-foreground,#fff)]",
        className,
      )}
    >
      <MessageSquarePlusIcon aria-hidden="true" className="size-4" />
    </button>
  );
}

function barText(notice: CommentModeNotice | null, touch: boolean): I18nKey {
  if (notice?.kind === "saved") return "noteComments.modeSaved";
  if (notice?.kind === "typing") return "noteComments.modeTyping";
  if (notice?.kind === "notHere") return "noteComments.cantComment";
  return touch ? "noteComments.modeHintTouch" : "noteComments.modeHint";
}

type BarProps = {
  on: boolean;
  touch: boolean;
  /** What just happened, said for a moment. */
  notice: CommentModeNotice | null;
  /** A comment is being written, or a panel covers the text: the bar steps aside. */
  hidden: boolean;
  onDone: () => void;
};

/**
 * Says comment mode is on and what to do (or what just happened), with Done to leave it. It sits at
 * the bottom of the text column, so it never covers the panel and the text can scroll clear of it.
 */
export function CommentModeBar({ on, touch, notice, hidden, onDone }: BarProps) {
  const locale = useLocale();
  const bar = useRef<HTMLDivElement>(null);

  // Typing while the text is read-only: the bar pulses as it says why.
  useEffect(() => {
    if (notice?.kind !== "typing" && notice?.kind !== "notHere") return;
    bar.current?.animate([{ transform: "scale(1)" }, { transform: "scale(1.05)" }, { transform: "scale(1)" }], { duration: 260 });
  }, [notice]);

  if (!on || hidden) return null;
  const text = barText(notice, touch);
  return (
    <div className="pointer-events-none sticky bottom-[calc(env(safe-area-inset-bottom)+16px)] z-20 mt-auto flex justify-center">
      <div
        ref={bar}
        role="status"
        data-comment-mode=""
        className="pointer-events-auto flex max-w-full items-center gap-2 rounded-full border border-[var(--comment-border)] bg-[var(--app-surface-elevated)] py-1.5 pr-1.5 pl-3.5 text-[13px] shadow-[var(--comment-shadow)]"
      >
        {notice?.kind === "saved" ? (
          <CheckIcon aria-hidden="true" className="size-4 shrink-0 text-[var(--app-tint,#2563eb)]" />
        ) : (
          <MessageSquarePlusIcon aria-hidden="true" className="size-4 shrink-0 text-[var(--app-tint,#2563eb)]" />
        )}
        <span className="min-w-0 truncate">{t(text, locale)}</span>
        {!touch && <kbd className="rounded border border-[var(--app-pane-border)] px-1 font-sans text-[11px] text-muted-foreground">Esc</kbd>}
        <button type="button" onClick={onDone} className={cn(buttonVariants({ size: "sm" }), "h-8 rounded-full px-3.5")}>
          {t("noteComments.modeDone", locale)}
        </button>
      </div>
    </div>
  );
}
