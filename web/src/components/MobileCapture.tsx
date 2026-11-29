import { useRef, useState, type FormEvent } from "react";
import { Drawer, DrawerBackdrop, DrawerContent, DrawerHandle, DrawerTitle, DrawerTrigger } from "@ui-sdk/react/drawer";
import { ArrowUpIcon, CalendarIcon, ChevronDownIcon, FileTextIcon, PlusIcon, XIcon } from "lucide-react";
import { ListGlyph } from "@/components/ListGlyph";
import { addDaysIso, formatDueDate, todayIso } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { storageGet, storageSet } from "@/lib/storage";
import { actions, prefsOf, useStore } from "@/lib/store";

/**
 * Floating iOS-style circular `+` capture button + compact keyboard-friendly bottom sheet.
 * Mounted per account (`key={user.id}`) so drafts never cross account boundaries.
 */
export function MobileCapture({ userId }: { userId: number }) {
  const { lists, currentListId, view } = useStore();
  const locale = useLocale();
  const key = `capture:${userId}`;
  const [title, setTitle] = useState(() => storageGet(key) ?? "");
  const [notes, setNotes] = useState("");
  const [notesVisible, setNotesVisible] = useState(false);
  const [listId, setListId] = useState<number | null>(null);
  const [date, setDate] = useState("");
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);

  const available = [...lists.values()].filter((l) => !prefsOf(l.id).archived);
  const selected = available.find((l) => l.id === listId) ?? available.find((l) => l.id === currentListId) ?? available[0];

  const today = todayIso();
  const tomorrow = addDaysIso(1);
  const isCustomDate = Boolean(date && date !== today && date !== tomorrow);

  function changeOpen(next: boolean) {
    if (sending.current) return;
    if (next) {
      setListId(selected?.id ?? null);
      setDate(view === "today" ? todayIso() : "");
      setNotes("");
      setNotesVisible(false);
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
      });
      if (ok) {
        setTitle("");
        setNotes("");
        setNotesVisible(false);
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
        <div className="flex justify-center pb-1">
          <DrawerHandle aria-label={t("task.new", locale)} />
        </div>
        <DrawerTitle className="sr-only">{t("task.new", locale)}</DrawerTitle>

        <form onSubmit={submit} className="flex flex-col gap-3">
          <div>
            <input
              autoFocus
              required
              maxLength={500}
              value={title}
              disabled={pending}
              enterKeyHint="done"
              aria-label={t("task.new", locale)}
              placeholder={t("capture.placeholder", locale)}
              className="ios-capture-input"
              onChange={(e) => {
                setTitle(e.target.value);
                storageSet(key, e.target.value);
              }}
            />
            {notesVisible && (
              <textarea
                rows={2}
                maxLength={4000}
                value={notes}
                disabled={pending}
                aria-label={t("task.note", locale)}
                placeholder={t("task.notePlaceholder", locale)}
                className="ios-capture-notes"
                onChange={(e) => setNotes(e.target.value)}
              />
            )}
          </div>

          {/* Quick-pick iOS chips row: date + custom picker + note toggle */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="ios-chip"
              data-active={date === today}
              disabled={pending}
              onClick={() => setDate((cur) => (cur === today ? "" : today))}
            >
              <CalendarIcon aria-hidden="true" className="size-3.5" />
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
              <CalendarIcon aria-hidden="true" className="size-3.5" />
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

            {date && (
              <button
                type="button"
                aria-label={t("task.dueClear", locale)}
                disabled={pending}
                onClick={() => setDate("")}
                className="inline-flex size-8 items-center justify-center rounded-full text-muted-foreground active:bg-muted"
              >
                <XIcon aria-hidden="true" className="size-3.5" />
              </button>
            )}

            {!notesVisible && (
              <button
                type="button"
                className="ios-chip"
                disabled={pending}
                onClick={() => setNotesVisible(true)}
              >
                <FileTextIcon aria-hidden="true" className="size-3.5" />
                <span>{t("task.note", locale)}</span>
              </button>
            )}
          </div>

          {error && (
            <p role="alert" className="text-[13px] text-destructive">
              {error}
            </p>
          )}

          {/* Compact footer bar: native list selector pill on left, iOS blue send pill on right */}
          <div className="flex items-center justify-between gap-3 border-t border-[var(--app-separator)] pt-3">
            {selected && (
              <label className="ios-chip max-w-[60%] cursor-pointer">
                <ListGlyph list={selected} size="sm" />
                <span className="truncate text-foreground">{selected.name}</span>
                {available.length > 1 && <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 opacity-65" />}
                {available.length > 1 && (
                  <select
                    aria-label={t("nav.lists", locale)}
                    value={selected.id}
                    disabled={pending}
                    onChange={(e) => setListId(Number(e.target.value))}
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

            <button
              type="submit"
              disabled={pending || !title.trim() || !selected}
              className="ios-send-btn ml-auto"
            >
              <span>{pending ? t("capture.saving", locale) : t("capture.add", locale)}</span>
              {!pending && <ArrowUpIcon aria-hidden="true" className="size-4 stroke-[2.5]" />}
            </button>
          </div>
        </form>
      </DrawerContent>
    </Drawer>
  );
}
