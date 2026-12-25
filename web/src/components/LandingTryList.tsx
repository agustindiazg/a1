import { useState, type FormEvent } from "react";
import { CheckIcon, PlusIcon, SparklesIcon } from "lucide-react";
import { t, useLocale, type I18nKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type TryTask = { id: number; label?: I18nKey; text?: string; done: boolean; who: string; due?: I18nKey; agent?: boolean };

const START: TryTask[] = [
  { id: 1, label: "landing.demo.task1", done: true, who: "M" },
  { id: 2, label: "landing.demo.task2", done: false, who: "A", due: "landing.demo.due" },
  { id: 3, label: "landing.demo.task3", done: false, who: "C", agent: true },
  { id: 4, label: "landing.demo.task4", done: false, who: "L" },
];

const TOMORROW = /(^|\s)(mañana|tomorrow)(\s|$)/i;

/** A small to-do list that works right on the landing page, in the visitor's browser. */
export function TryList() {
  const locale = useLocale();
  const [tasks, setTasks] = useState(START);
  const left = tasks.filter((task) => !task.done).length;

  function toggle(id: number) {
    setTasks((all) => all.map((task) => (task.id === id ? { ...task, done: !task.done } : task)));
  }

  function add(text: string) {
    const due = TOMORROW.test(text) ? "landing.try.tomorrow" : undefined;
    setTasks((all) => [...all, { id: Date.now(), text, done: false, who: t("landing.try.you", locale), due }]);
  }

  return (
    <figure aria-label={t("landing.demo.label", locale)} className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-[0_20px_50px_-20px_rgba(49,46,129,0.35)]">
      <div className="mb-2 flex items-center gap-3">
        <span aria-hidden="true" className="flex size-9 items-center justify-center rounded-lg bg-indigo-50 text-base">🚀</span>
        <div className="mr-auto">
          <p className="font-semibold">{t("landing.demo.project", locale)}</p>
          <p className="text-xs text-zinc-500">{t("landing.demo.members", locale)}</p>
        </div>
        <span className="text-xs font-medium text-zinc-500 tabular-nums">
          {left} {t("landing.try.left", locale)}
        </span>
        <span className="flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
          <span aria-hidden="true" className="size-2 animate-pulse rounded-full bg-emerald-500 motion-reduce:animate-none" />
          {t("landing.demo.live", locale)}
        </span>
      </div>
      <ul className="flex flex-col divide-y divide-zinc-100">
        {tasks.map((task) => (
          <TryRow key={task.id} task={task} onToggle={() => toggle(task.id)} />
        ))}
      </ul>
      <TryAdd onAdd={add} />
    </figure>
  );
}

function TryRow({ task, onToggle }: { task: TryTask; onToggle: () => void }) {
  const locale = useLocale();
  const text = task.label ? t(task.label, locale) : task.text;
  return (
    <li className="flex items-start gap-3 py-2.5">
      <button
        type="button"
        role="checkbox"
        aria-checked={task.done}
        aria-label={text}
        onClick={onToggle}
        className={cn(
          "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border-2 transition-colors",
          task.done ? "border-indigo-600 bg-indigo-600 text-white" : "border-zinc-300 hover:border-indigo-500",
        )}
      >
        {task.done && <CheckIcon aria-hidden="true" className="size-3.5" strokeWidth={3.5} />}
      </button>
      <span className="min-w-0 flex-1">
        <span className={cn("block text-sm", task.done && "text-zinc-400 line-through")}>{text}</span>
        {task.agent && (
          <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">
            <SparklesIcon aria-hidden="true" className="size-3" />
            {t("landing.demo.agent", locale)}
          </span>
        )}
      </span>
      {task.due && <span className="rounded-md bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-700">{t(task.due, locale)}</span>}
      <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-[0.6875rem] font-semibold text-zinc-600">
        {task.who}
      </span>
    </li>
  );
}

function TryAdd({ onAdd }: { onAdd: (text: string) => void }) {
  const locale = useLocale();
  const [text, setText] = useState("");

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const clean = text.trim();
    if (!clean) return;
    onAdd(clean);
    setText("");
  }

  return (
    <form onSubmit={onSubmit} className="mt-2 flex items-center gap-2 rounded-xl border border-dashed border-zinc-300 px-3 py-2 focus-within:border-indigo-500">
      <PlusIcon aria-hidden="true" className="size-4 text-zinc-400" />
      <input
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={t("landing.try.placeholder", locale)}
        aria-label={t("landing.try.placeholder", locale)}
        className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-zinc-400"
      />
      <button type="submit" className="rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-500">
        {t("landing.try.add", locale)}
      </button>
    </form>
  );
}
