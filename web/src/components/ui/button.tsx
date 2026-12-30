import type { ComponentProps } from "react";
import { Button as ButtonPrimitive } from "@ui-sdk/react/button";
import { cn } from "@/lib/utils";

// ui-sdk's web.css already draws an outlined button for every button-like slot
// (buttons, dialog/menu/popover triggers, closes). Variants layer A1's tokens on top,
// so `buttonVariants()` works on any of those parts, not just <Button>.
const variants = {
  default: "border-primary bg-primary text-primary-foreground hover:bg-primary/90 active:bg-primary/85",
  outline: "border-input bg-background text-foreground shadow-none hover:bg-muted active:bg-muted/80",
  secondary: "border-transparent bg-muted text-foreground hover:bg-muted/80",
  ghost: "border-transparent bg-transparent text-foreground shadow-none hover:bg-muted",
  destructive: "border-transparent bg-destructive text-white hover:bg-destructive/90 active:bg-destructive/85",
} as const;

const sizes = {
  default: "h-9 px-4 text-sm",
  sm: "h-8 px-3 text-xs",
  lg: "h-10 px-6 text-sm",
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
    "app-button rounded-md font-medium transition-[color,background-color,border-color,opacity] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-45 data-disabled:pointer-events-none data-disabled:opacity-45 [&_svg]:size-4 [&_svg]:shrink-0",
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
