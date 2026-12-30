import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Header of a section (a project's tasks, the home's projects), with its create action on the right. */
export function ProjectSectionHeader({
  title,
  action,
  accent = false,
}: {
  title: string;
  action?: { label: string; onClick: () => void };
  /** The action in the app's color, where it is the main way to create something. */
  accent?: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 px-2 md:px-0">
      <h2 className="min-w-0 truncate text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h2>
      {action && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={action.label}
          title={action.label}
          onClick={action.onClick}
          className={cn("-my-1 ml-auto size-10 shrink-0 md:size-8", accent ? "text-[var(--app-tint)]" : "text-muted-foreground hover:text-foreground")}
        >
          <PlusIcon aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
