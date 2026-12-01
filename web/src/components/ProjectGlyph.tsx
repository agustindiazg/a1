import { ListTodoIcon, UsersIcon, type LucideIcon } from "lucide-react";
import { projectColorVar } from "@/lib/project-style";
import { cn } from "@/lib/utils";
import type { Project } from "../../../shared/types.ts";

type Props = {
  project: Pick<Project, "icon" | "color" | "members">;
  /** "sm" for badges and menu rows (14px), "md" for sidebar rows (16px), "lg" for the project header. */
  size?: "sm" | "md" | "lg";
  /** Shown when the project has no emoji. Defaults to the shared/unshared project icon; null shows nothing but the color. */
  fallback?: LucideIcon | null;
  className?: string;
};

const box = { sm: "size-3.5 text-xs", md: "size-4 text-sm", lg: "size-6 text-xl" } as const;
const dot = { sm: "size-1.5", md: "size-2", lg: "size-2.5" } as const;

/**
 * A project's emoji (or a generic icon tinted with its color), next to its name. Decorative: the
 * name says what the project is, so screen readers skip it. Colors are named only where they're chosen.
 */
export function ProjectGlyph({ project, size = "md", fallback, className }: Props) {
  const color = project.color ? projectColorVar(project.color) : undefined;
  const Icon = fallback === undefined ? (project.members.length > 1 ? UsersIcon : ListTodoIcon) : fallback;
  if (project.icon) {
    return (
      <span aria-hidden="true" className={cn("relative inline-flex shrink-0 items-center justify-center leading-none", box[size], className)}>
        {project.icon}
        {color && (
          <span
            className={cn("absolute -right-0.5 -bottom-0.5 rounded-full ring-2 ring-background", dot[size])}
            style={{ background: color }}
          />
        )}
      </span>
    );
  }
  if (!Icon) {
    return color ? (
      <span aria-hidden="true" className={cn("inline-flex shrink-0 items-center justify-center", box[size], className)}>
        <span className={cn("rounded-full", dot[size])} style={{ background: color }} />
      </span>
    ) : null;
  }
  return (
    <Icon
      aria-hidden="true"
      className={cn("shrink-0", box[size], !color && "text-muted-foreground", className)}
      style={color ? { color } : undefined}
    />
  );
}
