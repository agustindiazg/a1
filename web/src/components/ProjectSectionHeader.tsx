import { PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Header of a project's Tasks, Notes, or Links section, with its create action on the right. */
export function ProjectSectionHeader({
  title,
  action,
}: {
  title: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 px-2 md:px-0">
      <h2 className="min-w-0 truncate text-xs font-semibold tracking-wide text-muted-foreground uppercase">{title}</h2>
      {action && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={action.label}
          title={action.label}
          onClick={action.onClick}
          className="ml-auto shrink-0 gap-1 whitespace-nowrap"
        >
          <PlusIcon aria-hidden="true" className="size-4" />
          <span>{action.label}</span>
        </Button>
      )}
    </div>
  );
}
