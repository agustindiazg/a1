import { useState, type FormEvent } from "react";
import { CalendarIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { addDaysIso, todayIso } from "@/lib/dates";
import { t, useLocale } from "@/lib/i18n";
import { actions } from "@/lib/store";
import type { Task } from "../../../shared/types.ts";

type Props = {
  task: Task | null;
  onClose: () => void;
};

export function DueDateDialog({ task, onClose }: Props) {
  const locale = useLocale();
  const [value, setValue] = useState(task?.dueDate ?? todayIso());

  function saveDate(dueDate: string | null) {
    if (!task) return;
    void actions.updateTask(task.id, { dueDate });
    onClose();
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    saveDate(value || null);
  }

  const today = todayIso();
  const tomorrow = addDaysIso(1);
  const nextWeek = addDaysIso(7);

  return (
    <ResponsiveSheet
      open={task !== null}
      onOpenChange={(next) => !next && onClose()}
      title={t("task.dueDate", locale)}
      description={task?.title}
      closeLabel={t("common.cancel", locale)}
      footer={null}
    >
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant={task?.dueDate === today ? "default" : "outline"} onClick={() => saveDate(today)}>
          <CalendarIcon />
          {t("task.dueToday", locale)}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={task?.dueDate === tomorrow ? "default" : "outline"}
          onClick={() => saveDate(tomorrow)}
        >
          {t("task.dueTomorrow", locale)}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={task?.dueDate === nextWeek ? "default" : "outline"}
          onClick={() => saveDate(nextWeek)}
        >
          {t("task.dueNextWeek", locale)}
        </Button>
        {task?.dueDate && (
          <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" onClick={() => saveDate(null)}>
            <XIcon />
            {t("task.dueClear", locale)}
          </Button>
        )}
      </div>

      <form key={task?.id ?? "none"} onSubmit={onSubmit} className="flex flex-col gap-4">
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          {t("task.duePick", locale)}
          <input
            type="date"
            value={value}
            onChange={(e) => setValue(e.currentTarget.value)}
            className="h-11 rounded-xl border bg-[var(--app-surface)] px-3 text-base outline-none focus-visible:ring-[3px] focus-visible:ring-ring md:h-9 md:rounded-md md:bg-background md:text-sm"
          />
        </label>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" className="hidden sm:inline-flex" onClick={onClose}>
            {t("common.cancel", locale)}
          </Button>
          <Button type="submit" className="h-11 rounded-xl md:h-9 md:rounded-md">
            {t("common.save", locale)}
          </Button>
        </div>
      </form>
    </ResponsiveSheet>
  );
}
