import { Toast, ToastAction, ToastClose, ToastDescription, ToastRegion, ToastTitle } from "@ui-sdk/react/toast";
import { CircleCheckIcon, InfoIcon, OctagonXIcon, TriangleAlertIcon } from "lucide-react";

export { toast } from "@ui-sdk/react/toast";

const icons = {
  success: <CircleCheckIcon aria-hidden="true" className="size-4 shrink-0 text-success" />,
  info: <InfoIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />,
  warning: <TriangleAlertIcon aria-hidden="true" className="size-4 shrink-0 text-warning" />,
  error: <OctagonXIcon aria-hidden="true" className="size-4 shrink-0 text-destructive" />,
} as const;

/** Place once near the root. `toast()` / `toast.error()` work from anywhere. */
export function Toaster() {
  return (
    <ToastRegion side="bottom" align="end">
      {(t) => (
        <Toast className="items-start gap-3">
          {t.type && t.type in icons ? icons[t.type as keyof typeof icons] : null}
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <ToastTitle className="font-medium" />
            <ToastDescription className="text-muted-foreground" />
          </div>
          <ToastAction />
          <ToastClose aria-label="Dismiss" />
        </Toast>
      )}
    </ToastRegion>
  );
}
