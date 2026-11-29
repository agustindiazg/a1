import { useRef, useState, type FormEvent } from "react";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerHandle, DrawerTitle, DrawerTrigger } from "@ui-sdk/react/drawer";
import { CalendarIcon, CheckIcon, ChevronLeftIcon, ChevronRightIcon, PlusIcon, UserCheckIcon, XIcon } from "lucide-react";
import { ListGlyph } from "@/components/ListGlyph";
import { UserAvatar } from "@/components/ui/user-avatar";
import { addDaysIso, formatDueDate, todayIso } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { listColorVar } from "@/lib/list-style";
import { storageGet, storageSet } from "@/lib/storage";
import { actions, displayName, prefsOf, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

type CaptureStep = "form" | "list" | "assignee";

/**
 * Floating iOS 26 circular `+` capture orb + native Apple Reminders-style New Task drawer.
 * Uses in-sheet drill-down for List & Assignee selection (never broken native <select> popups).
 * Mounted per account (`key={user.id}`) so drafts never cross account boundaries.
 */
export function MobileCapture({ userId }: { userId: number }) {
  const { lists, currentListId, view } = useStore();
  const locale = useLocale();
  const es = locale === "es";
  const key = `capture:${userId}`;
  const [title, setTitle] = useState(() => storageGet(key) ?? "");
  const [notes, setNotes] = useState("");
  const [listId, setListId] = useState<number | null>(null);
  const [date, setDate] = useState("");
  const [showCustomDate, setShowCustomDate] = useState(false);
  const [assigneeId, setAssigneeId] = useState<number | null>(null);
  const [step, setStep] = useState<CaptureStep>("form");
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);

  const available = [...lists.values()].filter((l) => !prefsOf(l.id).archived);
  const defaultList =
    (view === "list" && currentListId !== null ? available.find((l) => l.id === currentListId) : undefined) ??
    available.find((l) => l.id === currentListId) ??
    available[0];
  const selected = (listId !== null ? available.find((l) => l.id === listId) : undefined) ?? defaultList;
  const isShared = (selected?.members.length ?? 0) > 1;
  const effectiveAssignee =
    isShared && assigneeId !== null && selected?.members.some((m) => m.id === assigneeId) ? assigneeId : null;
  const assigneeMember = effectiveAssignee !== null ? selected?.members.find((m) => m.id === effectiveAssignee) : undefined;

  const today = todayIso();
  const tomorrow = addDaysIso(1);
  const isCustomDate = Boolean(date && date !== today && date !== tomorrow);

  function changeOpen(next: boolean) {
    if (sending.current) return;
    if (next) {
      // Always start on the currently viewed list instead of a stale previous selection.
      setListId(defaultList?.id ?? null);
      setDate(view === "today" ? todayIso() : "");
      setShowCustomDate(false);
      setNotes("");
      setAssigneeId(null);
      setStep("form");
      setError("");
    }
    setOpen(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending.current || !selected || !title.trim()) return;
    sending.current = true;
    setPending(true);
    setError("");
    try {
      const ok = await actions.addTask(selected.id, title.trim(), {
        dueDate: date || null,
        notes: notes.trim() || null,
        assignedTo: effectiveAssignee,
      });
      if (ok) {
        setTitle("");
        setNotes("");
        setAssigneeId(null);
        storageSet(key, "");
        setOpen(false);
      } else {
        setError(t("capture.errSave", locale));
      }
    } catch {
      setError(t("capture.errRetry", locale));
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  const canSubmit = !pending && Boolean(title.trim()) && Boolean(selected);

  return (
    <Drawer side="bottom" open={open} onOpenChange={changeOpen}>
      <DrawerTrigger
        className="mobile-glass-fab liquid-glass"
        disabled={!available.length}
        aria-label={t("task.new", locale)}
      >
        <PlusIcon aria-hidden="true" />
      </DrawerTrigger>

      <DrawerBackdrop className="bg-black/35" />
      <DrawerContent className="ios-sheet ios-capture-sheet">
        <div className="flex flex-col items-center pt-2.5 pb-1.5">
          <DrawerHandle aria-label={t("task.new", locale)} />
        </div>

        {step === "form" ? (
          <>
            {/* Native iOS Reminders-style sheet header: × close | Title | ✓ confirm */}
            <div className="flex items-center justify-between gap-3 px-5 pt-1 pb-3">
              <DrawerClose className="ios-sheet-close" disabled={pending} aria-label={t("common.cancel", locale)}>
                <XIcon aria-hidden="true" />
              </DrawerClose>
              <DrawerTitle className="text-[17px] font-semibold tracking-[-0.015em]">{t("task.new", locale)}</DrawerTitle>
              <button
                type="submit"
                form="mobile-capture-form"
                disabled={!canSubmit}
                aria-label={t("capture.add", locale)}
                className="ios-sheet-confirm"
              >
                <CheckIcon aria-hidden="true" />
              </button>
            </div>

            <form
              id="mobile-capture-form"
              onSubmit={submit}
              className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-y-contain px-5 pt-1 pb-6"
            >
              {/* Grouped Title + Notes card */}
              <div className="ios-grouped-card flex flex-col">
                <input
                  autoFocus
                  required
                  maxLength={500}
                  value={title}
                  disabled={pending}
                  enterKeyHint="done"
                  aria-label={t("task.new", locale)}
                  placeholder={t("capture.placeholder", locale)}
                  className="w-full border-0 bg-transparent px-4 py-3.5 text-[17px] leading-snug font-medium text-foreground outline-none placeholder:font-normal placeholder:text-muted-foreground"
                  onChange={(e) => {
                    setTitle(e.target.value);
                    storageSet(key, e.target.value);
                  }}
                />
                <div className="ml-4 h-[0.5px] bg-[var(--app-separator)]" />
                <textarea
                  rows={3}
                  maxLength={4000}
                  value={notes}
                  disabled={pending}
                  aria-label={t("task.note", locale)}
                  placeholder={t("task.notePlaceholder", locale)}
                  className="w-full resize-none border-0 bg-transparent px-4 py-3 text-[15px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground"
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>

              {/* Grouped Details card: List drill-down, Date chips + inline picker, Assignee drill-down */}
              <div className="ios-grouped-card flex flex-col">
                {selected && (
                  <button
                    type="button"
                    disabled={pending || available.length <= 1}
                    onClick={() => setStep("list")}
                    className="flex min-h-[50px] w-full items-center justify-between gap-3 px-4 py-2.5 text-left active:bg-muted/40 disabled:opacity-100"
                  >
                    <span className="text-[15px] text-muted-foreground">{es ? "Lista" : "List"}</span>
                    <span className="flex min-w-0 items-center gap-2 text-[15px] font-medium text-foreground">
                      <ListGlyph list={selected} size="sm" />
                      <span className="truncate">{selected.name}</span>
                      {available.length > 1 && <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/50" />}
                    </span>
                  </button>
                )}

                <div className="ml-4 h-[0.5px] bg-[var(--app-separator)]" />

                <div className="flex flex-col gap-3 px-4 py-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-[15px] text-muted-foreground">
                      <CalendarIcon aria-hidden="true" className="size-4" />
                      {t("task.dueDate", locale)}
                    </span>
                    {date && (
                      <button
                        type="button"
                        disabled={pending}
                        onClick={() => {
                          setDate("");
                          setShowCustomDate(false);
                        }}
                        className="text-[13px] font-medium text-[var(--app-tint)] active:opacity-60"
                      >
                        {t("task.clear", locale)}
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="ios-chip"
                      data-active={date === today}
                      disabled={pending}
                      onClick={() => {
                        setShowCustomDate(false);
                        setDate((cur) => (cur === today ? "" : today));
                      }}
                    >
                      <span>{t("task.dueToday", locale)}</span>
                    </button>
                    <button
                      type="button"
                      className="ios-chip"
                      data-active={date === tomorrow}
                      disabled={pending}
                      onClick={() => {
                        setShowCustomDate(false);
                        setDate((cur) => (cur === tomorrow ? "" : tomorrow));
                      }}
                    >
                      <span>{t("task.dueTomorrow", locale)}</span>
                    </button>
                    <button
                      type="button"
                      className="ios-chip"
                      data-active={showCustomDate || isCustomDate}
                      disabled={pending}
                      onClick={() => setShowCustomDate((v) => !v)}
                    >
                      <span>{isCustomDate ? formatDueDate(date, locale).label : t("task.duePick", locale)}</span>
                    </button>
                  </div>
                  {showCustomDate && (
                    <input
                      type="date"
                      value={date || today}
                      disabled={pending}
                      aria-label={t("task.dueDate", locale)}
                      onChange={(e) => setDate(e.target.value)}
                      className="h-11 w-full rounded-xl bg-[var(--app-sheet-pill)] px-3.5 text-[15px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  )}
                </div>

                {isShared && selected && (
                  <>
                    <div className="ml-4 h-[0.5px] bg-[var(--app-separator)]" />
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => setStep("assignee")}
                      className="flex min-h-[50px] w-full items-center justify-between gap-3 px-4 py-2.5 text-left active:bg-muted/40"
                    >
                      <span className="inline-flex items-center gap-2 text-[15px] text-muted-foreground">
                        <UserCheckIcon aria-hidden="true" className="size-4" />
                        {t("task.assignTo", locale)}
                      </span>
                      <span className="flex min-w-0 items-center gap-2 text-[15px] font-medium text-foreground">
                        {assigneeMember && <UserAvatar user={assigneeMember} size="xs" />}
                        <span className="truncate">
                          {assigneeMember ? displayName(assigneeMember) : es ? "Sin asignar" : "Unassigned"}
                        </span>
                        <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/50" />
                      </span>
                    </button>
                  </>
                )}
              </div>

              {error && (
                <p role="alert" className="px-1 text-[13px] text-destructive">
                  {error}
                </p>
              )}
            </form>
          </>
        ) : step === "list" ? (
          <>
            {/* In-sheet List picker subview */}
            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-4 pt-1 pb-3">
              <button
                type="button"
                onClick={() => setStep("form")}
                className="inline-flex items-center gap-0.5 justify-self-start py-1 text-[16px] font-medium text-[var(--app-tint)] active:opacity-60"
              >
                <ChevronLeftIcon aria-hidden="true" className="size-5 stroke-[2.2]" />
                <span>{es ? "Atrás" : "Back"}</span>
              </button>
              <DrawerTitle className="text-[17px] font-semibold tracking-[-0.015em]">{es ? "Elegir lista" : "Choose list"}</DrawerTitle>
              <span />
            </div>

            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain px-5 pt-1 pb-6">
              <div className="ios-grouped-card">
                {available.map((l) => {
                  const isSelected = l.id === selected?.id;
                  const color = l.color ? listColorVar(l.color) : "var(--app-tint)";
                  return (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => {
                        setListId(l.id);
                        setAssigneeId(null);
                        setStep("form");
                      }}
                      className="ios-grouped-row flex min-h-[52px] w-full items-center gap-3 px-4 py-2.5 text-left active:bg-muted/40"
                    >
                      <span
                        className="inline-flex size-8 shrink-0 items-center justify-center rounded-full"
                        style={l.icon ? { background: "var(--app-sheet-pill)" } : { background: color, color: "#ffffff" }}
                      >
                        {l.icon ? (
                          <span aria-hidden="true" className="text-[16px] leading-none">
                            {l.icon}
                          </span>
                        ) : (
                          <ListGlyph list={{ ...l, color: null }} size="md" className="text-white" />
                        )}
                      </span>
                      <span className={cn("min-w-0 flex-1 truncate text-[16px]", isSelected && "font-semibold")}>
                        {l.name}
                      </span>
                      {isSelected && <CheckIcon aria-hidden="true" className="size-5 shrink-0 text-[var(--app-tint)] stroke-[2.4]" />}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <>
            {/* In-sheet Assignee picker subview */}
            <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-4 pt-1 pb-3">
              <button
                type="button"
                onClick={() => setStep("form")}
                className="inline-flex items-center gap-0.5 justify-self-start py-1 text-[16px] font-medium text-[var(--app-tint)] active:opacity-60"
              >
                <ChevronLeftIcon aria-hidden="true" className="size-5 stroke-[2.2]" />
                <span>{es ? "Atrás" : "Back"}</span>
              </button>
              <DrawerTitle className="text-[17px] font-semibold tracking-[-0.015em]">{t("task.assignTo", locale)}</DrawerTitle>
              <span />
            </div>

            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain px-5 pt-1 pb-6">
              <div className="ios-grouped-card">
                <button
                  type="button"
                  onClick={() => {
                    setAssigneeId(null);
                    setStep("form");
                  }}
                  className="ios-grouped-row flex min-h-[52px] w-full items-center justify-between gap-3 px-4 py-2.5 text-left active:bg-muted/40"
                >
                  <span className={cn("text-[16px] text-muted-foreground", effectiveAssignee === null && "font-semibold text-foreground")}>
                    {es ? "Sin asignar" : "Unassigned"}
                  </span>
                  {effectiveAssignee === null && <CheckIcon aria-hidden="true" className="size-5 shrink-0 text-[var(--app-tint)] stroke-[2.4]" />}
                </button>
                {selected?.members.map((m) => {
                  const isSelected = effectiveAssignee === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setAssigneeId(m.id);
                        setStep("form");
                      }}
                      className="ios-grouped-row flex min-h-[52px] w-full items-center gap-3 px-4 py-2.5 text-left active:bg-muted/40"
                    >
                      <UserAvatar user={m} size="sm" />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className={cn("truncate text-[16px]", isSelected && "font-semibold")}>{displayName(m)}</span>
                        <span className="truncate text-[12.5px] text-muted-foreground">@{m.username}</span>
                      </div>
                      {isSelected && <CheckIcon aria-hidden="true" className="size-5 shrink-0 text-[var(--app-tint)] stroke-[2.4]" />}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </DrawerContent>
    </Drawer>
  );
}
