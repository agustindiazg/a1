// The page's toasts, recorded instead of shown, so a model test can press a toast's button (Undo).
type Action = { label: string; onAction: () => void };
type Options = { description?: string; action?: Action };
export type ShownToast = { kind: string; message: string; description: string | null; action: Action | null };

const shown: ShownToast[] = [];
const record = (kind: string) => (message: string, options?: Options) => {
  shown.push({ kind, message, description: options?.description ?? null, action: options?.action ?? null });
};
export const toast = Object.assign(record("toast"), { success: record("success"), error: record("error"), info: record("info"), warning: record("warning") });

/** Every toast this page has shown, oldest first. */
export const shownToasts = (): readonly ShownToast[] => shown;
