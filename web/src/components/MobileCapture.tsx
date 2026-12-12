import { CaptureLinkFields, CaptureNoteFields, CaptureProjectPicker } from "@/components/CaptureFields";
import { DraftTags } from "@/components/TagField";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerHandle, DrawerTitle } from "@ui-sdk/react/drawer";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import {
  BellIcon,
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  FlagIcon,
  PlusIcon,
  RepeatIcon,
  UserCheckIcon,
  XIcon,
} from "lucide-react";
import { ProjectGlyph } from "@/components/ProjectGlyph";
import { UserAvatar } from "@/components/ui/user-avatar";
import { toast } from "@/components/ui/toaster";
import { api } from "@/lib/api";
import { addDaysIso, formatDueDate, localTimezone, todayIso } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { useIsAndroidMobile } from "@/lib/media";
import { projectColorVar } from "@/lib/project-style";
import { ensurePushSubscription } from "@/lib/push";
import { storageGet, storageSet } from "@/lib/storage";
import { actions, displayName, prefsOf, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import { parseQuickInput, type QuickTokenKind } from "../../../shared/quick-parse.ts";
import { NOTE_BODY_MAX_BYTES, type RecurrenceRule, type TaskPriority } from "../../../shared/types.ts";

type CaptureStep = "form" | "project" | "assignee";
const captureKinds = { task: "capture.kindTask", note: "capture.kindNote", link: "capture.kindLink" } as const;
type CaptureKind = keyof typeof captureKinds;
const captureOrder: readonly CaptureKind[] = ["task", "note", "link"];
type ExtraDraft = { title: string; text: string; projectId: number | null; tags: string[] };

function emptyExtraDraft(projectId: number | null = null): ExtraDraft {
  return { title: "", text: "", projectId, tags: [] };
}

function normalizeCaptureLink(text: string): string | null {
  const raw = text.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw.includes("://") ? raw : `https://${raw}`);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.username && !parsed.password && parsed.href.length <= 4096
      ? parsed.href : null;
  } catch {
    return null;
  }
}

/** Existing mobile task editor, with a three-way capture picker in the Android presentation. */
export function MobileCapture({ userId }: { userId: number }) {
  const { projects, currentProjectId, view, captureOpen, captureDueDate, smartCapture, customViews, currentCustomViewId } = useStore();
  const locale = useLocale();
  const es = locale === "es";
  const unified = useIsAndroidMobile();
  const key = `capture:${userId}`;
  const [title, setTitle] = useState(() => storageGet(key) ?? "");
  const [projectId, setProjectId] = useState<number | null>(null);
  const [date, setDate] = useState("");
  const [showCustomDate, setShowCustomDate] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [time, setTime] = useState("");
  const [reminderOffset, setReminderOffset] = useState<number | null>(null);
  const [repeatKey, setRepeatKey] = useState<"none" | "daily" | "weekdays" | "weekly" | "monthly">("none");
  const [priority, setPriority] = useState<TaskPriority>(0);
  const [dismissedTokens, setDismissedTokens] = useState<ReadonlySet<QuickTokenKind>>(() => new Set());
  const [assigneeId, setAssigneeId] = useState<number | null>(null);
  const [step, setStep] = useState<CaptureStep>("form");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [captureKind, setCaptureKind] = useState<CaptureKind>("task");
  const [note, setNote] = useState(emptyExtraDraft);
  const [link, setLink] = useState(emptyExtraDraft);
  const kind = unified ? captureKind : "task";
  const sending = useRef(false);

  const available = [...projects.values()].filter((l) => !prefsOf(l.id).archived);
  // In a custom view, its first project (the one listed first when it was set up).
  const viewProjectIds = view === "custom-view" ? (customViews.find((v) => v.id === currentCustomViewId)?.projectIds ?? []) : [];
  const projectOnScreen =
    (view === "project" && currentProjectId !== null ? available.find((l) => l.id === currentProjectId) : undefined) ??
    viewProjectIds.map((id) => available.find((l) => l.id === id)).find((l) => l !== undefined);
  const defaultProject = projectOnScreen ??
    available.find((l) => l.id === currentProjectId) ??
    available[0];
  const selected = (projectId !== null ? available.find((l) => l.id === projectId) : undefined) ?? defaultProject;
  const isShared = (selected?.members.length ?? 0) > 1;
  const effectiveAssignee =
    isShared && assigneeId !== null && selected?.members.some((m) => m.id === assigneeId) ? assigneeId : null;
  const assigneeMember = effectiveAssignee !== null ? selected?.members.find((m) => m.id === effectiveAssignee) : undefined;

  const today = todayIso();
  const tomorrow = addDaysIso(1);
  const isCustomDate = Boolean(date && date !== today && date !== tomorrow);

  const parsedTitle = useMemo(
    () =>
      parseQuickInput(title, {
        members: selected?.members ?? [],
        todayIso: today,
        locale,
        dismissed: dismissedTokens,
        enableSmartTokens: smartCapture,
      }),
    [title, selected?.members, today, locale, dismissedTokens, smartCapture],
  );

  useEffect(() => {
    if (!captureOpen) return;
    // Always start on the currently viewed project instead of a stale previous selection.
    setProjectId(defaultProject?.id ?? null);
    setDate(captureDueDate ?? (view === "today" ? todayIso() : ""));
    setShowCustomDate(false);
    setMoreOpen(false);
    setTime("");
    setReminderOffset(null);
    setRepeatKey("none");
    setPriority(0);
    setDismissedTokens(new Set());
    setAssigneeId(null);
    setStep("form");
    setError("");
    setTags([]);
    setCaptureKind(view === "notes" ? "note" : view === "links" ? "link" : "task");
    // In Inbox-style screens, notes and links stay private unless a destination is picked explicitly.
    setNote(emptyExtraDraft(projectOnScreen?.id));
    setLink(emptyExtraDraft(projectOnScreen?.id));
  }, [captureOpen]); // intentionally only when the sheet opens, not when `defaultProject` or `view` change under it

  function changeOpen(next: boolean) {
    if (sending.current) return;
    actions.setCaptureOpen(next);
  }

  function buildMobileRecurrence(): RecurrenceRule | null {
    if (repeatKey === "daily") return { freq: "daily", interval: 1, mode: "schedule" };
    if (repeatKey === "weekdays") return { freq: "weekly", interval: 1, mode: "schedule", byWeekday: [1, 2, 3, 4, 5] };
    if (repeatKey === "weekly") return { freq: "weekly", interval: 1, mode: "schedule" };
    if (repeatKey === "monthly") return { freq: "monthly", interval: 1, mode: "schedule" };
    return null;
  }

  const extra = kind === "note" ? note : link;
  const updateExtra = kind === "note" ? setNote : setLink;
  const canSubmit = !pending && (kind === "task"
    ? Boolean(selected && parsedTitle.title)
    : (extra.projectId === null || available.some((p) => p.id === extra.projectId))
      && Boolean(kind === "note" ? extra.title.trim() || extra.text.trim() : extra.text.trim()));
  const drawerTitle = t(unified ? "capture.create" : "task.new", locale);

  async function saveTask(): Promise<boolean> {
    if (!selected || !parsedTitle.title) return false;
    const effectiveDate = date || parsedTitle.dueDate || null;
    const effectiveTime = effectiveDate ? (time || parsedTitle.dueTime || null) : null;
    const effectiveRecurrence = buildMobileRecurrence() ?? parsedTitle.recurrence;
    const effectivePriority: TaskPriority = priority || parsedTitle.priority || 0;
    const effectiveRemOffset = reminderOffset ?? parsedTitle.reminderOffsetMinutes ?? (effectiveTime ? 0 : null);
    const effectiveTz = effectiveDate && (effectiveTime || effectiveRemOffset !== null) ? localTimezone() : null;
    const reminders = effectiveDate && effectiveRemOffset !== null ? [{ offsetMinutes: effectiveRemOffset }] : undefined;
    if (reminders) void ensurePushSubscription().catch(() => {});

    return actions.addTask(selected.id, parsedTitle.title, {
      dueDate: effectiveDate,
      dueTime: effectiveTime,
      dueTz: effectiveTz,
      priority: effectivePriority,
      recurrence: effectiveRecurrence,
      reminders,
      tags,
      assignedTo: effectiveAssignee ?? parsedTitle.assignee?.id ?? null,
    });
  }

  async function saveExtra(kind: "note" | "link"): Promise<boolean> {
    if (kind === "note") {
      const body = extra.text.trim();
      if (new TextEncoder().encode(body).length > NOTE_BODY_MAX_BYTES) {
        setError(t("capture.noteTooLong", locale));
        return false;
      }
      const saved = await actions.createNote(extra.projectId, extra.title.trim() || t("notes.untitled", locale), {
        body, tags: extra.tags, open: false,
      });
      if (!saved) {
        setError(t("capture.errSave", locale));
        return false;
      }
      toast.success(t("capture.noteSaved", locale), { action: {
        label: t("notes.open", locale), onAction: () => actions.openNote(saved.id),
      } });
    } else {
      const url = normalizeCaptureLink(extra.text);
      if (!url) {
        setError(t("capture.urlInvalid", locale));
        return false;
      }
      await api("POST", "/api/links", { url, title: extra.title.trim(), projectId: extra.projectId, tags: extra.tags });
      actions.invalidateLinks();
      toast.success(t("capture.linkSaved", locale));
    }
    updateExtra(emptyExtraDraft());
    return true;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending.current || !canSubmit) return;
    sending.current = true;
    setPending(true);
    setError("");
    try {
      if (kind !== "task") {
        if (await saveExtra(kind)) actions.setCaptureOpen(false);
        return;
      }
      if (await saveTask()) {
        setTitle("");
        setAssigneeId(null);
        setDismissedTokens(new Set());
        storageSet(key, "");
        actions.setCaptureOpen(false);
      } else {
        setError(t("capture.errSave", locale));
      }
    } catch (err) {
      setError(kind !== "task" && err instanceof Error ? err.message : t("capture.errRetry", locale));
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return (
    <Drawer side="bottom" open={captureOpen} dismissible={!pending} onOpenChange={changeOpen}>
      <DrawerBackdrop className="bg-black/35" />
      <DrawerContent className="ios-sheet ios-capture-sheet">
        <div className="flex shrink-0 flex-col items-center pt-2.5 pb-1.5">
          <DrawerHandle aria-label={drawerTitle} />
        </div>

        {step === "form" ? (
          <>
            {/* Native iOS Reminders-style sheet header: × close | Title | ✓ confirm */}
            <div className="app-capture-header flex shrink-0 items-center justify-between gap-3 px-5 pt-1 pb-3">
              <DrawerClose className="ios-sheet-close" disabled={pending} aria-label={t("common.cancel", locale)}>
                <XIcon aria-hidden="true" />
              </DrawerClose>
              <DrawerTitle className="text-[17px] font-semibold tracking-[-0.015em]">{drawerTitle}</DrawerTitle>
              <button
                type="submit"
                form="mobile-capture-form"
                disabled={!canSubmit}
                aria-label={t(unified ? "common.save" : "capture.add", locale)}
                className="ios-sheet-confirm"
              >
                <CheckIcon aria-hidden="true" />
                <span className="android-only">{t("common.save", locale)}</span>
              </button>
            </div>

            {unified && (
              <div className="shrink-0 px-5 pb-3">
                <SegmentedControl
                  className="app-capture-type"
                  aria-label={t("capture.kindLabel", locale)}
                  value={kind}
                  disabled={pending}
                  onValueChange={(value) => {
                    if (value === "task" || value === "note" || value === "link") {
                      setCaptureKind(value);
                      setError("");
                    }
                  }}
                >
                  <SegmentedControlIndicator />
                  {captureOrder.map((value) => (
                    <SegmentedControlItem key={value} value={value}>{t(captureKinds[value], locale)}</SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </div>
            )}
            <form
              id="mobile-capture-form"
              onSubmit={submit}
              className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto overscroll-y-contain px-5 pt-1 pb-5"
            >
              {kind !== "task" ? (
                <>
                  {kind === "note" ? (
                    <CaptureNoteFields title={extra.title} body={extra.text} disabled={pending}
                      onTitle={(title) => updateExtra((draft) => ({ ...draft, title }))}
                      onBody={(text) => updateExtra((draft) => ({ ...draft, text }))} />
                  ) : (
                    <CaptureLinkFields title={extra.title} url={extra.text} disabled={pending} shortUrl
                      onTitle={(title) => updateExtra((draft) => ({ ...draft, title }))}
                      onUrl={(text) => updateExtra((draft) => ({ ...draft, text }))} />
                  )}
                  <CaptureProjectPicker value={extra.projectId} projects={available} disabled={pending}
                    onChange={(projectId) => updateExtra((draft) => ({ ...draft, projectId }))} />
                  <div className="flex"><DraftTags tags={extra.tags} projectId={extra.projectId}
                    onChange={(tags) => updateExtra((draft) => ({ ...draft, tags }))} /></div>
                </>
              ) : (
                <>
              {/* Title card */}
              <div className="app-form-field ios-grouped-card flex flex-col">
                <input
                  autoFocus={!unified}
                  required
                  maxLength={500}
                  value={title}
                  disabled={pending}
                  enterKeyHint="done"
                  aria-label={t("task.new", locale)}
                  placeholder={t("capture.placeholder", locale)}
                  className="w-full border-0 bg-transparent px-4 py-3 text-[17px] leading-snug font-medium text-foreground outline-none placeholder:font-normal placeholder:text-muted-foreground"
                  onChange={(e) => {
                    setTitle(e.target.value);
                    if (dismissedTokens.size > 0) setDismissedTokens(new Set());
                    storageSet(key, e.target.value);
                  }}
                />
                {parsedTitle.tokens.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 px-4 pb-2.5">
                    {parsedTitle.tokens.map((tok) => (
                      <span
                        key={tok.kind}
                        className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2.5 py-0.5 text-[12px] font-medium text-foreground"
                      >
                        <span>{tok.label}</span>
                        <button
                          type="button"
                          aria-label={`${t("task.clear", locale)} ${tok.raw}`}
                          onClick={() => setDismissedTokens((cur) => new Set(cur).add(tok.kind))}
                          className="opacity-70 active:opacity-100"
                        >
                          <XIcon className="size-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Grouped Details card: Project drill-down, Date chips + inline picker, Assignee drill-down */}
              <div className="ios-grouped-card flex flex-col">
                {selected && (
                  <button
                    type="button"
                    disabled={pending || available.length <= 1}
                    onClick={() => setStep("project")}
                    className="flex min-h-[50px] w-full items-center justify-between gap-3 px-4 py-2.5 text-left active:bg-muted/40 disabled:opacity-100"
                  >
                    <span className="text-[15px] text-muted-foreground">{es ? "Proyecto" : "Project"}</span>
                    <span className="flex min-w-0 items-center gap-2 text-[15px] font-medium text-foreground">
                      <ProjectGlyph project={selected} size="sm" />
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

                <div className="ml-4 h-[0.5px] bg-[var(--app-separator)]" />
                <DraftTags variant="row" tags={tags} onChange={setTags} projectId={selected?.id} />
              </div>

              {/* Progressive disclosure: collapsed by default so casual capture stays minimal */}
              <div className="ios-grouped-card flex flex-col">
                <button
                  type="button"
                  disabled={pending}
                  aria-expanded={moreOpen}
                  onClick={() => setMoreOpen((v) => !v)}
                  className="flex min-h-[48px] w-full items-center justify-between gap-3 px-4 py-2.5 text-left active:bg-muted/40"
                >
                  <span className="inline-flex items-center gap-2 text-[15px] font-medium text-[var(--app-tint)]">
                    {moreOpen ? <ChevronDownIcon aria-hidden="true" className="size-4" /> : <PlusIcon aria-hidden="true" className="size-4" />}
                    <span>{moreOpen ? t("capture.lessOptions", locale) : t("capture.moreOptions", locale)}</span>
                  </span>
                  {!moreOpen && (
                    <span className="truncate text-[13px] text-muted-foreground">{t("capture.moreHint", locale)}</span>
                  )}
                </button>

                {moreOpen && (
                  <>
                    <div className="ml-4 h-[0.5px] bg-[var(--app-separator)]" />
                    {/* Priority */}
                    <div className="flex flex-col gap-2.5 px-4 py-3">
                      <span className="inline-flex items-center gap-2 text-[14px] text-muted-foreground">
                        <FlagIcon aria-hidden="true" className="size-4" />
                        {t("prio.label", locale)}
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {(
                          [
                            [0, t("prio.none", locale)],
                            [1, `! ${t("prio.low", locale)}`],
                            [2, `!! ${t("prio.medium", locale)}`],
                            [3, `!!! ${t("prio.high", locale)}`],
                          ] as [TaskPriority, string][]
                        ).map(([p, lbl]) => (
                          <button
                            key={p}
                            type="button"
                            className="ios-chip"
                            data-active={priority === p}
                            onClick={() => setPriority(p)}
                          >
                            <span>{lbl}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="ml-4 h-[0.5px] bg-[var(--app-separator)]" />
                    {/* Time + Reminder */}
                    <div className="flex flex-col gap-2.5 px-4 py-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-2 text-[14px] text-muted-foreground">
                          <ClockIcon aria-hidden="true" className="size-4" />
                          {t("time.label", locale)}
                        </span>
                        <input
                          type="time"
                          aria-label={t("time.label", locale)}
                          value={time}
                          onChange={(e) => {
                            const val = e.currentTarget.value;
                            setTime(val);
                            if (val && !date) setDate(today);
                            if (val && reminderOffset === null) setReminderOffset(0);
                          }}
                          className="h-9 rounded-lg bg-[var(--app-sheet-pill)] px-2.5 text-[15px] text-foreground outline-none"
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <BellIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
                        {(
                          [
                            [null, t("reminder.none", locale)],
                            [0, t("reminder.atTime", locale)],
                            [15, t("reminder.15m", locale)],
                            [60, t("reminder.1h", locale)],
                          ] as [number | null, string][]
                        ).map(([off, lbl]) => (
                          <button
                            key={String(off)}
                            type="button"
                            className="ios-chip"
                            data-active={reminderOffset === off}
                            onClick={() => {
                              setReminderOffset(off);
                              if (off !== null && !date) setDate(today);
                            }}
                          >
                            <span>{lbl}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="ml-4 h-[0.5px] bg-[var(--app-separator)]" />
                    {/* Repeat */}
                    <div className="flex flex-col gap-2.5 px-4 py-3">
                      <span className="inline-flex items-center gap-2 text-[14px] text-muted-foreground">
                        <RepeatIcon aria-hidden="true" className="size-4" />
                        {t("repeat.label", locale)}
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {(
                          [
                            ["none", t("repeat.none", locale)],
                            ["daily", t("repeat.daily", locale)],
                            ["weekdays", t("repeat.weekdays", locale)],
                            ["weekly", t("repeat.weekly", locale)],
                            ["monthly", t("repeat.monthly", locale)],
                          ] as const
                        ).map(([rk, lbl]) => (
                          <button
                            key={rk}
                            type="button"
                            className="ios-chip"
                            data-active={repeatKey === rk}
                            onClick={() => {
                              setRepeatKey(rk);
                              if (rk !== "none" && !date) setDate(today);
                            }}
                          >
                            <span>{lbl}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}
              </div>

                {unified && !selected && <p className="px-1 text-sm text-muted-foreground">{t("capture.needsProject", locale)}</p>}
                </>
              )}

              {error && (
                <p role="alert" className="px-1 text-[13px] text-destructive">
                  {error}
                </p>
              )}
            </form>
          </>
        ) : step === "project" ? (
          <>
            {/* In-sheet Project picker subview */}
            <div className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 px-4 pt-1 pb-3">
              <button
                type="button"
                onClick={() => setStep("form")}
                className="inline-flex items-center gap-0.5 justify-self-start py-1 text-[16px] font-medium text-[var(--app-tint)] active:opacity-60"
              >
                <ChevronLeftIcon aria-hidden="true" className="size-5 stroke-[2.2]" />
                <span>{es ? "Atrás" : "Back"}</span>
              </button>
              <DrawerTitle className="text-[17px] font-semibold tracking-[-0.015em]">{es ? "Elegir proyecto" : "Choose project"}</DrawerTitle>
              <span />
            </div>

            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-y-contain px-5 pt-1 pb-6">
              <div className="ios-grouped-card">
                {available.map((l) => {
                  const isSelected = l.id === selected?.id;
                  const color = l.color ? projectColorVar(l.color) : "var(--app-tint)";
                  return (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => {
                        setProjectId(l.id);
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
                          <ProjectGlyph project={{ ...l, color: null }} size="md" className="text-white" />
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
            <div className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 px-4 pt-1 pb-3">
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
