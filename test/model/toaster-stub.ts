// The page's toasts, recorded instead of shown, so a model test can press a toast's button (Undo) or close it.
type Action = { label: string; onAction: () => void };
type Reason = "timeout" | "close-press" | "swipe" | "escape-key" | "action" | "imperative";
type Options = { description?: string; action?: Action; onDismiss?: (details: { reason: Reason; cancel: () => void }) => void };
export type ShownToast = { kind: string; message: string; description: string | null; action: Action | null; dismiss: (reason?: Reason) => void };

const shown: ShownToast[] = [];
const record = (kind: string) => (message: string, options?: Options) => {
  const dismiss = (reason: Reason = "timeout") => options?.onDismiss?.({ reason, cancel: () => undefined });
  shown.push({ kind, message, description: options?.description ?? null, action: options?.action ?? null, dismiss });
};
export const toast = Object.assign(record("toast"), { success: record("success"), error: record("error"), info: record("info"), warning: record("warning") });

/** Every toast this page has shown, oldest first. */
export const shownToasts = (): readonly ShownToast[] => shown;
