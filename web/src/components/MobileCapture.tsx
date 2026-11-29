import { useRef, useState, type FormEvent } from "react";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerHandle, DrawerTitle, DrawerTrigger } from "@ui-sdk/react/drawer";
import { CalendarIcon, CheckIcon, ChevronRightIcon, PlusIcon, UserCheckIcon, XIcon } from "lucide-react";
import { ListGlyph } from "@/components/ListGlyph";
import { addDaysIso, formatDueDate, todayIso } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { storageGet, storageSet } from "@/lib/storage";
import { actions, displayName, prefsOf, useStore } from "@/lib/store";

/**
 * Floating iOS 26 circular `+` capture orb + spacious Apple Reminders-style New Task drawer.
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
  const [assigneeId, setAssigneeId] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);

  const available = [...lists.values()].filter((l) => !prefsOf(l.id).archived);
  const selected = available.find((l) => l.id === listId) ?? available.find((l) => l.id === currentListId) ?? available[0];
  const isShared = (selected?.members.length ?? 0) > 1;
  const effectiveAssignee =
    isShared && assigneeId !== null && selected?.members.some((m) => m.id === assigneeId) ? assigneeId : null;

  const today = todayIso();
  const tomorrow = addDaysIso(1);
  const isCustomDate = Boolean(date && date !== today && date !== tomorrow);

  function changeOpen(next: boolean) {
    if (sending.current) return;
    if (next) {
      setListId(selected?.id ?? null);
      setDate(view === "today" ? todayIso() : "");
      setNotes("");
      setAssigneeId(null);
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

        {/* Native iOS Reminders-style sheet header: × close | Title | ✓ primary confirm */}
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
          {/* Grouped Title + Notes card (Apple Reminders style) */}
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

          {/* Grouped Details card: List, Date, and Assignee (if shared) */}
          <div className="ios-grouped-card flex flex-col">
            {/* List selector row */}
            {selected && (
              <label className="relative flex min-h-[50px] cursor-pointer items-center justify-between gap-3 px-4 py-2.5">
                <span className="text-[15px] text-muted-foreground">{es ? "Lista" : "List"}</span>
                <span className="flex min-w-0 items-center gap-2 text-[15px] font-medium text-foreground">
                  <ListGlyph list={selected} size="sm" />
                  <span className="truncate">{selected.name}</span>
                  {available.length > 1 && <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/50" />}
                </span>
                {available.length > 1 && (
                  <select
                    aria-label={t("nav.lists", locale)}
                    value={selected.id}
                    disabled={pending}
                    onChange={(e) => {
                      setListId(Number(e.target.value));
                      setAssigneeId(null);
                    }}
                    className="absolute inset-0 cursor-pointer opacity-0"
                  >
                    {available.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                )}
              </label>
            )}

            <div className="ml-4 h-[0.5px] bg-[var(--app-separator)]" />

            {/* Due date row with one-tap pills + native calendar picker */}
            <div className="flex flex-col gap-2.5 px-4 py-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-2 text-[15px] text-muted-foreground">
                  <CalendarIcon aria-hidden="true" className="size-4" />
                  {t("task.dueDate", locale)}
                </span>
                {date && (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => setDate("")}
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
                  onClick={() => setDate((cur) => (cur === today ? "" : today))}
                >
                  <span>{t("task.dueToday", locale)}</span>
                </button>
                <button
                  type="button"
                  className="ios-chip"
                  data-active={date === tomorrow}
                  disabled={pending}
                  onClick={() => setDate((cur) => (cur === tomorrow ? "" : tomorrow))}
                >
                  <span>{t("task.dueTomorrow", locale)}</span>
                </button>
                <label className="ios-chip cursor-pointer" data-active={isCustomDate}>
                  <span>{isCustomDate ? formatDueDate(date, locale).label : t("task.duePick", locale)}</span>
                  <input
                    type="date"
                    value={date}
                    disabled={pending}
                    aria-label={t("task.dueDate", locale)}
                    onChange={(e) => setDate(e.target.value)}
                    className="absolute inset-0 cursor-pointer opacity-0"
                  />
                </label>
              </div>
            </div>

            {/* Assignee selector row for shared lists */}
            {isShared && selected && (
              <>
                <div className="ml-4 h-[0.5px] bg-[var(--app-separator)]" />
                <label className="relative flex min-h-[50px] cursor-pointer items-center justify-between gap-3 px-4 py-2.5">
                  <span className="inline-flex items-center gap-2 text-[15px] text-muted-foreground">
                    <UserCheckIcon aria-hidden="true" className="size-4" />
                    {t("task.assignTo", locale)}
                  </span>
                  <span className="flex min-w-0 items-center gap-1.5 text-[15px] font-medium text-foreground">
                    <span className="truncate">
                      {effectiveAssignee !== null
                        ? displayName(selected.members.find((m) => m.id === effectiveAssignee)!)
                        : es
                          ? "Sin asignar"
                          : "Unassigned"}
                    </span>
                    <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/50" />
                  </span>
                  <select
                    aria-label={t("task.assignTo", locale)}
                    value={effectiveAssignee ?? ""}
                    disabled={pending}
                    onChange={(e) => setAssigneeId(e.target.value ? Number(e.target.value) : null)}
                    className="absolute inset-0 cursor-pointer opacity-0"
                  >
                    <option value="">{es ? "Sin asignar" : "Unassigned"}</option>
                    {selected.members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {displayName(m)}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
          </div>

          {error && (
            <p role="alert" className="px-1 text-[13px] text-destructive">
              {error}
            </p>
          )}

          {/* Full-width primary action button */}
          <button
            type="submit"
            disabled={!canSubmit}
            className="mt-auto h-12 w-full rounded-2xl bg-[var(--app-tint)] text-[16px] font-semibold text-white transition-opacity active:opacity-80 disabled:opacity-35"
          >
            {pending ? t("capture.saving", locale) : t("capture.add", locale)}
          </button>
        </form>
      </DrawerContent>
    </Drawer>
  );
}
