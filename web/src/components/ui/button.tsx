import type { ComponentProps } from "react";
import { Button as ButtonPrimitive } from "@ui-sdk/react/button";
import { cn } from "@/lib/utils";

// ui-sdk's web.css already draws an outlined button for every button-like slot
// (buttons, dialog/menu/popover triggers, closes). Variants layer shadcn's looks on top,
// so `buttonVariants()` works on any of those parts, not just <Button>.
const variants = {
  default: "border-primary bg-primary text-primary-foreground hover:bg-primary/90",
  outline: "shadow-xs",
  secondary: "border-transparent bg-muted hover:bg-muted/70",
  ghost: "border-transparent bg-transparent shadow-none hover:bg-muted",
  destructive: "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive/90",
} as const;

const sizes = {
  default: "h-9 px-4",
  sm: "h-8 px-3 text-sm",
  lg: "h-10 px-6",
  icon: "size-9 p-0",
  "icon-sm": "size-8 p-0",
} as const;

export type ButtonVariant = keyof typeof variants;
export type ButtonSize = keyof typeof sizes;

export function buttonVariants({
  variant = "default",
  size = "default",
  className,
}: { variant?: ButtonVariant; size?: ButtonSize; className?: string } = {}): string {
  return cn(
    "app-button rounded-md transition-[color,background-color,box-shadow] focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50 data-disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
    variants[variant],
    sizes[size],
    className,
  );
}

type ButtonProps = Omit<ComponentProps<typeof ButtonPrimitive>, "className"> & {
  className?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
};

export function Button({ className, variant, size, ...props }: ButtonProps) {
  return <ButtonPrimitive className={buttonVariants({ variant, size, className })} {...props} />;
}
