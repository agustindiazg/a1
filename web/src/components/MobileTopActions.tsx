import { PlusIcon } from "lucide-react";
import { t, useLocale } from "@/lib/i18n";
import { actions, prefsOf, useStore } from "@/lib/store";

/**
 * Shared mobile top-right Create Task (`+`) Liquid Glass button.
 * Opens the global native New Task bottom drawer (`MobileCapture`).
 */
export function MobileTopActions() {
  const { lists } = useStore();
  const locale = useLocale();
  const hasActiveList = [...lists.values()].some((l) => !prefsOf(l.id).archived);

  return (
    <button
      type="button"
      disabled={!hasActiveList}
      onClick={() => actions.setCaptureOpen(true)}
      aria-label={t("task.new", locale)}
      className="ios-glass-circle-btn ios-glass-add-btn liquid-glass"
    >
      <PlusIcon aria-hidden="true" />
    </button>
  );
}
