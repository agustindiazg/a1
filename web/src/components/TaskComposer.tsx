import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type FormEvent, type ReactNode } from "react";
import { RotateCcwIcon, XIcon } from "lucide-react";
import { ContainerPicker, fieldClass, fieldLabel } from "@/components/ContainerPicker";
import { NativeSelect } from "@/components/ui/native-select";
import { DraftTags } from "@/components/TagField";
import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { toast } from "@/components/ui/toaster";
import { localTimezone, todayIso } from "@/lib/dates";
import { t, tf, useLocale, type I18nKey } from "@/lib/i18n";
import { ensurePushSubscription } from "@/lib/push";
import { actions, displayName, useStore } from "@/lib/store";
import { parseQuickInput, type QuickParseResult, type QuickTokenKind } from "../../../shared/quick-parse.ts";
import type { Project, Task, TaskPriority } from "../../../shared/types.ts";

type Draft = {
  title: string;
  date: string;
  /** Not chosen (`undefined`): the project being looked at, and the person its tasks are filtered by. */
  projectId?: number;
  assigneeId?: number | null;
  priority: TaskPriority;
  tags: string[];
  /** Words in the title that were recognized (a date, a priority…) and turned back into plain text. */
  dismissed: ReadonlySet<QuickTokenKind>;
};

const PRIORITIES: { value: TaskPriority; label: I18nKey }[] = [
  { value: 0, label: "prio.none" },
  { value: 1, label: "prio.low" },
  { value: 2, label: "prio.medium" },
  { value: 3, label: "prio.high" },
];

const EMPTY: Draft = { title: "", date: "", priority: 0, tags: [], dismissed: new Set() };

/** Parse pasted multi-line text (plain projects, bullets, markdown checklists) into individual titles. */
function parsePastedLines(raw: string): string[] {
  if (!raw.includes("\n")) return [];
  const items = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "").trim())
    .filter(Boolean)
    .map((line) => line.slice(0, 500));
  return items.length >= 2 ? items.slice(0, 50) : [];
}

/** When it's due: a date that was picked wins over one written in the title. */
function scheduleOf(draft: Draft, parsed: QuickParseResult) {
  const dueDate = draft.date || parsed.dueDate;
  if (!dueDate) return {};
  const offsetMinutes = parsed.reminderOffsetMinutes ?? (parsed.dueTime ? 0 : null);
  return {
    dueDate,
    dueTime: parsed.dueTime,
    dueTz: offsetMinutes === null ? null : localTimezone(),
    reminders: offsetMinutes === null ? undefined : [{ offsetMinutes }],
  };
}

function createTask(projectId: number, draft: Draft, parsed: QuickParseResult, assignedTo: number | null): Promise<boolean> {
  const schedule = scheduleOf(draft, parsed);
  if (schedule.reminders) void ensurePushSubscription().catch(() => {});
  return actions.addTask(projectId, parsed.title, {
    ...schedule,
    priority: draft.priority || (parsed.priority ?? 0),
    recurrence: parsed.recurrence,
    tags: draft.tags,
    assignedTo,
  });
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-1 flex-col gap-2">
      <span className={fieldLabel}>{label}</span>
      {children}
    </label>
  );
}

/** What was recognized in the title, each removable. */
function RecognizedChips({ parsed, onDismiss }: { parsed: QuickParseResult; onDismiss: (kind: QuickTokenKind) => void }) {
  const locale = useLocale();
  if (parsed.tokens.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {parsed.tokens.map((token) => (
        <span key={token.kind} className="inline-flex items-center gap-1 rounded-full border bg-muted/45 px-3 py-1 text-xs font-medium">
          {token.label}
          <button
            type="button" aria-label={`${t("task.clear", locale)} ${token.raw}`} onClick={() => onDismiss(token.kind)}
            className="ml-1 rounded opacity-70 hover:opacity-100"
          >
            <XIcon aria-hidden="true" className="size-3" />
          </button>
        </span>
      ))}
    </div>
  );
}

/** The fields show what the title says until they are changed; emptying one turns its words back into plain text. */
function Details({ draft, parsed, project, assigneeId, onChange }: {
  draft: Draft;
  parsed: QuickParseResult;
  project: Project;
  assigneeId: number | null;
  onChange: (changes: Partial<Draft>) => void;
}) {
  const { projects } = useStore();
  const locale = useLocale();
  const without = (kind: QuickTokenKind) => ({ dismissed: new Set(draft.dismissed).add(kind) });
  return (
    <>
      <div className="flex gap-3">
        <Field label={t("task.dueDate", locale)}>
          <input
            type="date" className={fieldClass} value={draft.date || (parsed.dueDate ?? "")}
            onChange={({ target: { value } }) => onChange({ date: value, ...(!value && without("date")) })}
          />
        </Field>
        <Field label={t("prio.label", locale)}>
          <NativeSelect className={fieldClass} value={draft.priority || (parsed.priority ?? 0)}
            onChange={(event) => {
              const priority = PRIORITIES[event.target.selectedIndex]?.value ?? 0;
              onChange({ priority, ...(!priority && without("priority")) });
            }}
          >
            {PRIORITIES.map(({ value, label }) => <option key={value} value={value}>{t(label, locale)}</option>)}
          </NativeSelect>
        </Field>
      </div>
      {project.members.length > 1 && (
        <Field label={t("task.assignTo", locale)}>
          <NativeSelect className={fieldClass} value={assigneeId ?? ""}
            onChange={({ target: { value } }) => onChange(value ? { assigneeId: Number(value) } : { assigneeId: null, ...without("assignee") })}
          >
            <option value="">{t("add.nobody", locale)}</option>
            {project.members.map((member) => <option key={member.id} value={member.id}>{displayName(member)}</option>)}
          </NativeSelect>
        </Field>
      )}
      {/* A task always lives in a project, so there is no private choice. */}
      <ContainerPicker value={project.id} onChange={(id) => { if (id !== null) onChange({ projectId: id }); }} projects={projects} allowPrivate={false} />
      <div className="flex"><DraftTags tags={draft.tags} onChange={(tags) => onChange({ tags })} projectId={project.id} /></div>
    </>
  );
}

/** Typing something already sitting in Completed (e.g. groceries) offers to bring it back instead. */
function RestoreCompleted({ projectId, title, onRestore }: { projectId: number; title: string; onRestore: (task: Task) => void }) {
  const { tasks } = useStore();
  const locale = useLocale();
  const wanted = title.toLowerCase();
  const match = wanted && [...tasks.values()].find((task) => task.projectId === projectId && task.done && task.title.toLowerCase() === wanted);
  if (!match) return null;
  return (
    <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-1 text-xs text-muted-foreground">
      <span className="truncate">{tf("task.alreadyCompleted", { title: match.title }, locale)}</span>
      <Button type="button" variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-foreground" onClick={() => onRestore(match)}>
        <RotateCcwIcon aria-hidden="true" />{t("task.restore", locale)}
      </Button>
    </div>
  );
}

/**
 * The new-task form of a project, on wider screens. Phones have their own (`MobileCapture`); both open with
 * `actions.setCaptureOpen(true)`. It stays mounted, so a task the server rejects can come back with its text.
 */
export function TaskComposer({ project: current, defaultAssignee }: { project: Project; defaultAssignee: number | null }) {
  const { captureOpen, projects, smartCapture } = useStore();
  const locale = useLocale();
  const titleInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  const [draft, setDraft] = useState(EMPTY);
  const project = projects.get(draft.projectId ?? current.id) ?? current;
  const parsed = useMemo(
    () => parseQuickInput(draft.title, { members: project.members, todayIso: todayIso(), locale, dismissed: draft.dismissed, enableSmartTokens: smartCapture }),
    [draft.title, draft.dismissed, project.members, locale, smartCapture],
  );
  const chosen = draft.assigneeId === undefined ? (parsed.assignee?.id ?? defaultAssignee) : draft.assigneeId;
  const assigneeId = project.members.some((member) => member.id === chosen) ? chosen : null;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      actions.setCaptureOpen(false); // leaving the project closes its form
    };
  }, []);

  const change = (changes: Partial<Draft>) => setDraft((cur) => ({ ...cur, ...changes }));

  function close() {
    setDraft(EMPTY);
    actions.setCaptureOpen(false);
  }

  async function save(another: boolean) {
    if (!parsed.title) return;
    const sent = draft;
    const saving = createTask(project.id, sent, parsed, assigneeId);
    // The row is already in the list: don't wait for the server.
    if (another) {
      setDraft({ ...EMPTY, projectId: sent.projectId });
      titleInput.current?.focus();
    } else close();
    if ((await saving) || !mounted.current) return;
    setDraft((cur) => (cur.title === "" ? sent : cur));
    actions.setCaptureOpen(true);
  }

  async function onPaste(event: ClipboardEvent<HTMLInputElement>) {
    const titles = parsePastedLines(event.clipboardData.getData("text"));
    if (titles.length === 0) return;
    event.preventDefault();
    try {
      const n = await actions.addTasksBulk(project.id, titles);
      toast.success(tf("add.pasted", { n }, locale));
      if (mounted.current) close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("capture.errRetry", locale));
    }
  }

  return (
    <ResponsiveSheet
      open={captureOpen} onOpenChange={(open) => { if (!open) close(); }} title={t("task.new", locale)}
      closeLabel={t("common.cancel", locale)} dialogClassName="max-w-md gap-4" footer={null}
    >
      <form className="flex min-h-0 flex-col gap-3" onSubmit={(event: FormEvent) => { event.preventDefault(); void save(false); }}>
        <input
          ref={titleInput} className={fieldClass} value={draft.title} maxLength={500} autoComplete="off"
          onChange={(event) => change({ title: event.target.value, dismissed: EMPTY.dismissed })} onPaste={(event) => void onPaste(event)}
          placeholder={t("capture.placeholder", locale)} aria-label={t("task.new", locale)}
        />
        <RecognizedChips parsed={parsed} onDismiss={(kind) => change({ dismissed: new Set(draft.dismissed).add(kind) })} />
        <RestoreCompleted projectId={project.id} title={parsed.title} onRestore={(task) => { actions.checkTask(task.id, false); close(); }} />
        <Details draft={draft} parsed={parsed} project={project} assigneeId={assigneeId} onChange={change} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" disabled={!parsed.title} onClick={() => void save(true)}>{t("add.another", locale)}</Button>
          <Button type="submit" disabled={!parsed.title}>{t("add.saveTask", locale)}</Button>
        </div>
      </form>
    </ResponsiveSheet>
  );
}
