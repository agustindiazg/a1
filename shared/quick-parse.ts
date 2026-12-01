// Deterministic inline quick-parse for power users (shared by desktop & mobile composers).
// Extracts @assignee, priority (p1-p3 / !alta / !high), due date, due time, recurrence, and reminder offset
// while preserving reversible chips so false positives can be dismissed in 1 click.

import { addUtcDays, formatRecurrenceSummary } from "./recurrence.ts";
import type { Member, RecurrenceRule, TaskPriority } from "./types.ts";

export type QuickTokenKind = "assignee" | "priority" | "date" | "time" | "recurrence" | "reminder";

export type QuickToken = {
  kind: QuickTokenKind;
  raw: string;
  label: string;
};

export type QuickParseResult = {
  title: string;
  assignee: Pick<Member, "id" | "username" | "displayName"> | null;
  priority: TaskPriority | null;
  dueDate: string | null;
  dueTime: string | null;
  recurrence: RecurrenceRule | null;
  reminderOffsetMinutes: number | null;
  tokens: QuickToken[];
};

type Span = { start: number; end: number; kind: QuickTokenKind; raw: string; label: string };

const WEEKDAY_MAP: Record<string, number> = {
  domingo: 0, dom: 0, sunday: 0, sun: 0,
  lunes: 1, lun: 1, monday: 1, mon: 1,
  martes: 2, mar: 2, tuesday: 2, tue: 2,
  miércoles: 3, miercoles: 3, mie: 3, mié: 3, wednesday: 3, wed: 3,
  jueves: 4, jue: 4, thursday: 4, thu: 4,
  viernes: 5, vie: 5, friday: 5, fri: 5,
  sábado: 6, sabado: 6, sab: 6, sáb: 6, saturday: 6, sat: 6,
};

function nextWeekdayIso(todayIso: string, targetDow: number): string {
  const [y, m, d] = todayIso.split("-").map(Number);
  const curDow = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  let diff = (targetDow - curDow + 7) % 7;
  if (diff === 0) diff = 7;
  return addUtcDays(todayIso, diff);
}

function overlaps(spans: Span[], start: number, end: number): boolean {
  return spans.some((s) => start < s.end && end > s.start);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function priorityLabel(p: TaskPriority, locale: "en" | "es"): string {
  const es = locale === "es";
  if (p === 3) return es ? "!!! Alta" : "!!! High";
  if (p === 2) return es ? "!! Media" : "!! Medium";
  return es ? "! Baja" : "! Low";
}

function reminderLabel(mins: number, locale: "en" | "es"): string {
  const es = locale === "es";
  if (mins === 0) return es ? "A la hora" : "At time";
  if (mins % 1440 === 0) {
    const d = mins / 1440;
    return es ? `${d}d antes` : `${d}d before`;
  }
  if (mins % 60 === 0) {
    const h = mins / 60;
    return es ? `${h}h antes` : `${h}h before`;
  }
  return es ? `${mins}m antes` : `${mins}m before`;
}

export function parseQuickInput(
  raw: string,
  opts: {
    members?: readonly Pick<Member, "id" | "username" | "displayName">[];
    todayIso: string;
    locale?: "en" | "es";
    dismissed?: ReadonlySet<QuickTokenKind>;
    enableSmartTokens?: boolean;
  },
): QuickParseResult {
  const locale = opts.locale ?? "en";
  const es = locale === "es";
  const dismissed = opts.dismissed ?? new Set<QuickTokenKind>();
  const smart = opts.enableSmartTokens !== false;
  const spans: Span[] = [];

  let assignee: Pick<Member, "id" | "username" | "displayName"> | null = null;
  let priority: TaskPriority | null = null;
  let dueDate: string | null = null;
  let dueTime: string | null = null;
  let recurrence: RecurrenceRule | null = null;
  let reminderOffsetMinutes: number | null = null;

  // 1. @username mention (always enabled in shared projects, matching existing A1 behavior)
  const members = opts.members ?? [];
  if (members.length >= 2 && !dismissed.has("assignee")) {
    const matches = [...raw.matchAll(/(?:^|\s)(@([a-zA-Z0-9_.-]+))(?=\s|$)/g)];
    for (let i = matches.length - 1; i >= 0; i--) {
      const m = matches[i]!;
      const handle = m[2]!.toLowerCase();
      const member = members.find((u) => u.username.toLowerCase() === handle);
      if (member) {
        const fullMatchStart = m.index! + (m[0].length - m[1]!.length);
        const end = fullMatchStart + m[1]!.length;
        spans.push({
          start: fullMatchStart,
          end,
          kind: "assignee",
          raw: m[1]!,
          label: member.displayName?.trim() || `@${member.username}`,
        });
        assignee = member;
        break;
      }
    }
  }

  if (smart) {
    // 2. Recurrence (match before date so "cada lunes" isn't consumed as bare "lunes")
    if (!dismissed.has("recurrence")) {
      const recPatterns: { re: RegExp; build: (m: RegExpMatchArray) => RecurrenceRule | null }[] = [
        {
          re: /(?:^|\s)((?:todos los d[ií]as|cada d[ií]a|every day|daily))(?=\s|$)/gi,
          build: () => ({ freq: "daily", interval: 1, mode: "schedule" }),
        },
        {
          re: /(?:^|\s)((?:d[ií]as h[aá]biles|cada d[ií]a h[aá]bil|every weekday|weekdays))(?=\s|$)/gi,
          build: () => ({ freq: "weekly", interval: 1, mode: "schedule", byWeekday: [1, 2, 3, 4, 5] }),
        },
        {
          re: /(?:^|\s)((?:cada|every)(!?)\s+(\d+)\s+(d[ií]as?|days?|semanas?|weeks?|mes(?:es)?|months?|a[ñn]os?|years?))(?=\s|$)/gi,
          build: (m) => {
            const mode = m[2] === "!" ? "completion" : "schedule";
            const interval = Math.max(1, Math.min(365, Number(m[3])));
            const unit = m[4]!.toLowerCase();
            if (unit.startsWith("d")) return { freq: "daily", interval, mode };
            if (unit.startsWith("s") || unit.startsWith("w")) return { freq: "weekly", interval, mode };
            if (unit.startsWith("m")) return { freq: "monthly", interval, mode };
            if (unit.startsWith("a") || unit.startsWith("y")) return { freq: "yearly", interval, mode };
            return null;
          },
        },
        {
          re: /(?:^|\s)((?:cada|every)(!?)\s+(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|monday|tuesday|wednesday|thursday|friday|saturday|sunday))(?=\s|$)/gi,
          build: (m) => {
            const mode = m[2] === "!" ? "completion" : "schedule";
            const dow = WEEKDAY_MAP[m[3]!.toLowerCase()];
            if (dow === undefined) return null;
            return { freq: "weekly", interval: 1, mode, byWeekday: [dow] };
          },
        },
        {
          re: /(?:^|\s)((?:cada semana|semanal|every week|weekly))(?=\s|$)/gi,
          build: () => ({ freq: "weekly", interval: 1, mode: "schedule" }),
        },
        {
          re: /(?:^|\s)((?:cada mes|mensual|every month|monthly))(?=\s|$)/gi,
          build: () => ({ freq: "monthly", interval: 1, mode: "schedule" }),
        },
        {
          re: /(?:^|\s)((?:cada a[ñn]o|anual|every year|yearly))(?=\s|$)/gi,
          build: () => ({ freq: "yearly", interval: 1, mode: "schedule" }),
        },
      ];

      for (const { re, build } of recPatterns) {
        const m = [...raw.matchAll(re)].at(-1);
        if (!m) continue;
        const tokenText = m[1]!;
        const start = m.index! + (m[0].length - tokenText.length);
        const end = start + tokenText.length;
        if (overlaps(spans, start, end)) continue;
        const rule = build(m);
        if (rule) {
          recurrence = rule;
          spans.push({ start, end, kind: "recurrence", raw: tokenText, label: formatRecurrenceSummary(rule, locale) });
          break;
        }
      }
    }

    // 3. Priority: standalone p1/p2/p3, !alta/!media/!baja, !high/!med/!medium/!low, or standalone !/!!/!!!
    if (!dismissed.has("priority")) {
      const m = [...raw.matchAll(/(?:^|\s)(p[123]|!(?:alta|media|baja|high|medium|med|low)|!{2,3})(?=\s|$)/gi)].at(-1);
      if (m) {
        const tok = m[1]!;
        const start = m.index! + (m[0].length - tok.length);
        const end = start + tok.length;
        if (!overlaps(spans, start, end)) {
          const low = tok.toLowerCase();
          if (low === "p1" || low === "!alta" || low === "!high" || low === "!!!") priority = 3;
          else if (low === "p2" || low === "!media" || low === "!med" || low === "!medium" || low === "!!") priority = 2;
          else if (low === "p3" || low === "!baja" || low === "!low") priority = 1;
          if (priority) {
            spans.push({ start, end, kind: "priority", raw: tok, label: priorityLabel(priority, locale) });
          }
        }
      }
    }

    // 4. Reminder offset: 🔔15m / 🔔1h / 🔔0m / 🔔1d or recordar 15m / remind 15m
    if (!dismissed.has("reminder")) {
      const m = [...raw.matchAll(/(?:^|\s)((?:🔔\s*|recordar\s+|remind\s+)(\d+)\s*(m|min|h|hr|d))(?=\s|$)/gi)].at(-1);
      if (m) {
        const tok = m[1]!;
        const start = m.index! + (m[0].length - tok.length);
        const end = start + tok.length;
        if (!overlaps(spans, start, end)) {
          const val = Number(m[2]);
          const unit = m[3]!.toLowerCase();
          const mins = unit.startsWith("d") ? val * 1440 : unit.startsWith("h") ? val * 60 : val;
          if (Number.isFinite(mins) && mins >= 0 && mins <= 43200) {
            reminderOffsetMinutes = mins;
            spans.push({ start, end, kind: "reminder", raw: tok, label: reminderLabel(mins, locale) });
          }
        }
      }
    }

    // 5. Time: (optional "a las "|"at ") + HH:MM (24h) or H(:MM)?am/pm
    if (!dismissed.has("time")) {
      const m = [
        ...raw.matchAll(/(?:^|\s)((?:(?:a las|at)\s+)?(?:([01]?\d|2[0-3]):([0-5]\d)(?:\s*(am|pm))?|([1-9]|1[0-2])\s*(am|pm)))(?=\s|$)/gi),
      ].at(-1);
      if (m) {
        const tok = m[1]!;
        const start = m.index! + (m[0].length - tok.length);
        const end = start + tok.length;
        if (!overlaps(spans, start, end)) {
          let hh: number;
          let mm: number;
          if (m[2] !== undefined && m[3] !== undefined) {
            hh = Number(m[2]);
            mm = Number(m[3]);
            const mer = m[4]?.toLowerCase();
            if (mer === "pm" && hh < 12) hh += 12;
            if (mer === "am" && hh === 12) hh = 0;
          } else {
            hh = Number(m[5]);
            mm = 0;
            const mer = m[6]?.toLowerCase();
            if (mer === "pm" && hh < 12) hh += 12;
            if (mer === "am" && hh === 12) hh = 0;
          }
          if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
            dueTime = `${pad2(hh)}:${pad2(mm)}`;
            spans.push({ start, end, kind: "time", raw: tok, label: dueTime });
          }
        }
      }
    }

    // 6. Date: hoy/today, mañana/tomorrow, pasado mañana, próxima semana/next week, or weekday
    if (!dismissed.has("date")) {
      const datePatterns: { re: RegExp; resolve: (m: RegExpMatchArray) => { iso: string; label: string } | null }[] = [
        {
          re: /(?:^|\s)(pasado ma[ñn]ana)(?=\s|$)/gi,
          resolve: () => ({ iso: addUtcDays(opts.todayIso, 2), label: es ? "Pasado mañana" : "In 2 days" }),
        },
        {
          re: /(?:^|\s)(pr[oó]xima semana|next week)(?=\s|$)/gi,
          resolve: () => ({ iso: addUtcDays(opts.todayIso, 7), label: es ? "Próxima semana" : "Next week" }),
        },
        {
          re: /(?:^|\s)(hoy|today)(?=\s|$)/gi,
          resolve: () => ({ iso: opts.todayIso, label: es ? "Hoy" : "Today" }),
        },
        {
          re: /(?:^|\s)(ma[ñn]ana|tomorrow)(?=\s|$)/gi,
          resolve: () => ({ iso: addUtcDays(opts.todayIso, 1), label: es ? "Mañana" : "Tomorrow" }),
        },
        {
          re: /(?:^|\s)((?:(?:el|on)\s+)?(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|monday|tuesday|wednesday|thursday|friday|saturday|sunday))(?=\s|$)/gi,
          resolve: (m) => {
            const dow = WEEKDAY_MAP[m[2]!.toLowerCase()];
            if (dow === undefined) return null;
            const iso = nextWeekdayIso(opts.todayIso, dow);
            const rawDay = m[2]!;
            return { iso, label: rawDay[0]!.toUpperCase() + rawDay.slice(1).toLowerCase() };
          },
        },
      ];

      for (const { re, resolve } of datePatterns) {
        const m = [...raw.matchAll(re)].at(-1);
        if (!m) continue;
        const tok = m[1]!;
        const start = m.index! + (m[0].length - tok.length);
        const end = start + tok.length;
        if (overlaps(spans, start, end)) continue;
        const resolved = resolve(m);
        if (resolved) {
          dueDate = resolved.iso;
          spans.push({ start, end, kind: "date", raw: tok, label: resolved.label });
          break;
        }
      }
    }

    // If user typed a time or recurrence without an explicit date, infer a sensible default date (today, or matching weekday).
    if (!dueDate && recurrence) {
      if (recurrence.freq === "weekly" && recurrence.byWeekday && recurrence.byWeekday.length === 1) {
        const [y, m, d] = opts.todayIso.split("-").map(Number);
        const curDow = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
        dueDate = curDow === recurrence.byWeekday[0] ? opts.todayIso : nextWeekdayIso(opts.todayIso, recurrence.byWeekday[0]!);
      } else {
        dueDate = opts.todayIso;
      }
    } else if (!dueDate && dueTime) {
      dueDate = opts.todayIso;
    }
  }

  // Strip matched spans from right to left.
  let cleaned = raw;
  const sortedDesc = [...spans].sort((a, b) => b.start - a.start);
  for (const s of sortedDesc) {
    cleaned = `${cleaned.slice(0, s.start)} ${cleaned.slice(s.end)}`;
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();

  // Safety net: if stripping tokens left an empty title, keep the raw string untouched and clear tokens.
  if (!cleaned && raw.trim()) {
    return {
      title: raw.trim(),
      assignee: null,
      priority: null,
      dueDate: null,
      dueTime: null,
      recurrence: null,
      reminderOffsetMinutes: null,
      tokens: [],
    };
  }

  const order: QuickTokenKind[] = ["date", "time", "reminder", "recurrence", "priority", "assignee"];
  const tokens: QuickToken[] = [...spans]
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
    .map(({ kind, raw: r, label }) => ({ kind, raw: r, label }));

  return {
    title: cleaned,
    assignee,
    priority,
    dueDate,
    dueTime,
    recurrence,
    reminderOffsetMinutes,
    tokens,
  };
}
