import { useState, type FormEvent } from "react";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { CalendarIcon, XIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { addDaysIso, todayIso } from "@/lib/dates";
import { actions } from "@/lib/store";
import type { Task } from "../../../shared/types.ts";

type Props = {
  task: Task | null;
  onClose: () => void;
};

export function DueDateDialog({ task, onClose }: Props) {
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
    <Dialog open={task !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogBackdrop />
      <DialogContent>
        <div className="flex flex-col gap-1.5">
          <DialogTitle className="text-lg font-semibold">Due date</DialogTitle>
          {task && <DialogDescription className="truncate text-muted-foreground">{task.title}</DialogDescription>}
        </div>

        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant={task?.dueDate === today ? "default" : "outline"} onClick={() => saveDate(today)}>
            <CalendarIcon />
            Today
          </Button>
          <Button
            type="button"
            size="sm"
            variant={task?.dueDate === tomorrow ? "default" : "outline"}
            onClick={() => saveDate(tomorrow)}
          >
            Tomorrow
          </Button>
          <Button
            type="button"
            size="sm"
            variant={task?.dueDate === nextWeek ? "default" : "outline"}
            onClick={() => saveDate(nextWeek)}
          >
            Next week
          </Button>
          {task?.dueDate && (
            <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" onClick={() => saveDate(null)}>
              <XIcon />
              Clear
            </Button>
          )}
        </div>

        <form key={task?.id ?? "none"} onSubmit={onSubmit} className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Pick a date
            <input
              type="date"
              value={value}
              onChange={(e) => setValue(e.currentTarget.value)}
              className="h-9 rounded-md border bg-background px-3 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
            />
          </label>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose className={buttonVariants({ variant: "outline" })}>Cancel</DialogClose>
            <Button type="submit">Save</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
