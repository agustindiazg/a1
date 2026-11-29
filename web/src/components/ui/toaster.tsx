import { Toast, ToastAction, ToastClose, ToastDescription, ToastRegion, ToastTitle } from "@ui-sdk/react/toast";
import { CircleCheckIcon, InfoIcon, OctagonXIcon, TriangleAlertIcon } from "lucide-react";
import { useIsMobile } from "@/lib/media";

export { toast } from "@ui-sdk/react/toast";

const icons = {
  success: <CircleCheckIcon aria-hidden="true" className="size-4 shrink-0 text-success" />,
  info: <InfoIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />,
  warning: <TriangleAlertIcon aria-hidden="true" className="size-4 shrink-0 text-warning" />,
  error: <OctagonXIcon aria-hidden="true" className="size-4 shrink-0 text-destructive" />,
} as const;

const mobileIcons = {
  success: <CircleCheckIcon aria-hidden="true" className="size-[15px] shrink-0 stroke-[2.2] text-success" />,
  warning: <TriangleAlertIcon aria-hidden="true" className="size-[15px] shrink-0 stroke-[2.2] text-warning" />,
  error: <OctagonXIcon aria-hidden="true" className="size-[15px] shrink-0 stroke-[2.2] text-destructive" />,
} as const;

/**
 * Place once near the root. `toast()` / `toast.error()` work from anywhere.
 * Desktop: bottom-right card stack. Mobile: compact 40px single-line Liquid Glass accessory
 * capsule centered 10px above the bottom dock (max 1 visible, swipe down to dismiss).
 */
export function Toaster() {
  const isMobile = useIsMobile();

  return (
    <ToastRegion
      side="bottom"
      align={isMobile ? "center" : "end"}
      maxVisible={isMobile ? 1 : 3}
    >
      {(t) =>
        isMobile ? (
          <Toast className="ios-toast-pill">
            {t.type && t.type in mobileIcons ? mobileIcons[t.type as keyof typeof mobileIcons] : null}
            <ToastTitle className="ios-toast-title" />
            <ToastAction className="ios-toast-action" />
            {t.type === "error" && <ToastClose aria-label="Dismiss" className="ios-toast-close" />}
          </Toast>
        ) : (
          <Toast className="items-start gap-3">
            {t.type && t.type in icons ? icons[t.type as keyof typeof icons] : null}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <ToastTitle className="font-medium" />
              <ToastDescription className="text-muted-foreground" />
            </div>
            <ToastAction />
            <ToastClose aria-label="Dismiss" />
          </Toast>
        )
      }
    </ToastRegion>
  );
}
