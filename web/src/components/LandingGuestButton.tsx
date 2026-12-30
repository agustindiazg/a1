import { useState } from "react";
import { CircleAlertIcon, UserRoundIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { authErrorMessage } from "@/lib/account-errors";
import { t, useLocale } from "@/lib/i18n";
import { actions } from "@/lib/store";
import { cn } from "@/lib/utils";

export const LANDING_REPO_URL = "https://github.com/agustindiazg/a1";

/** The guest button: one click creates a guest account and opens the app. */
export function GuestButton({ className, buttonClassName }: { className?: string; buttonClassName?: string }) {
  const locale = useLocale();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function onGuest() {
    setPending(true);
    setError("");
    try {
      await actions.signInAsGuest();
    } catch (err) {
      setError(authErrorMessage(err));
      setPending(false);
    }
  }

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <Button
        size="lg"
        className={buttonClassName}
        pendingAnnouncement={t("landing.tryGuestPending", locale)}
        disabled={pending}
        focusableWhenDisabled
        onClick={() => void onGuest()}
      >
        <UserRoundIcon />
        {t("landing.tryGuest", locale)}
      </Button>
      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-lg bg-white px-3 py-2 text-sm text-destructive">
          <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}
