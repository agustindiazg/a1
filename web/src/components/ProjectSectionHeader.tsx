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
          variant="ghost"
          size="icon-sm"
          aria-label={action.label}
          title={action.label}
          onClick={action.onClick}
          className="-my-1 ml-auto size-10 shrink-0 text-muted-foreground hover:text-foreground md:size-8"
        >
          <PlusIcon aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
