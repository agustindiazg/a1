import { RefreshCwIcon, XIcon } from "lucide-react";
import { t, useLocale } from "@/lib/i18n";
import { applyPwaUpdate, dismissPwaUpdate, usePwaUpdate } from "@/lib/pwa-update";

/**
 * Persistent, non-intrusive floating pill shown when a newer PWA build is live on the server.
 * Sits cleanly above the Liquid Glass dock on phones and bottom-right on desktop.
 */
export function UpdateBanner() {
  const { available, dismissed, applying } = usePwaUpdate();
  const locale = useLocale();

  if (!available || dismissed) return null;

  return (
    <div role="status" aria-live="polite" className="pwa-update-banner">
      <div className="pwa-update-pill liquid-glass">
        <RefreshCwIcon
          aria-hidden="true"
          className={`size-4 shrink-0 text-[var(--app-tint)] ${applying ? "animate-spin" : ""}`}
        />
        <span className="min-w-0 truncate text-[13.5px] font-medium text-foreground">
          {applying ? t("update.updating", locale) : t("update.available", locale)}
        </span>
        <button
          type="button"
          disabled={applying}
          onClick={() => void applyPwaUpdate()}
          className="pwa-update-btn"
        >
          {t("update.action", locale)}
        </button>
        <button
          type="button"
          disabled={applying}
          onClick={dismissPwaUpdate}
          aria-label={t("update.dismiss", locale)}
          className="pwa-update-dismiss"
        >
          <XIcon aria-hidden="true" className="size-3.5 stroke-[2.25]" />
        </button>
      </div>
    </div>
  );
}
