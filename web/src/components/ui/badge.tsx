import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

// ui-sdk has no Badge; this is shadcn's, in plain Tailwind.

const variants = {
  default: "border-transparent bg-primary text-primary-foreground",
  secondary: "border-transparent bg-muted text-foreground",
  outline: "text-foreground",
} as const;

type BadgeProps = ComponentProps<"span"> & { variant?: keyof typeof variants };

export function Badge({ className, variant = "default", ...props }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      className={cn(
        "inline-flex w-fit shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap tabular-nums [&>svg]:size-3",
        variants[variant],
        className,
      )}
      {...props}
    />
  );
}
