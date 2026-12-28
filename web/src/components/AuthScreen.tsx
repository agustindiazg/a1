import { useEffect, useState, type FormEvent } from "react";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from "@ui-sdk/react/password-input";
import { ChevronLeftIcon, CircleAlertIcon, UserRoundIcon, UsersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authErrorMessage } from "@/lib/account-errors";
import { api } from "@/lib/api";
import { getPendingInvite } from "@/lib/router";
import { goToSignedOut, isStandaloneDisplay } from "@/lib/signed-out-nav";
import { APP_ICON_URL } from "@/lib/env";
import { t, useLocale } from "@/lib/i18n";
import { actions } from "@/lib/store";
import type { InvitePreview } from "../../../shared/types.ts";

export function AuthScreen({ initialMode = "login" }: { initialMode?: "login" | "signup" }) {
  const locale = useLocale();
  const [mode, setMode] = useState<"login" | "signup">(initialMode);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [guestPending, setGuestPending] = useState(false);
  const [invite, setInvite] = useState<InvitePreview | null>(null);
  const resetEnabled = usePasswordResetEnabled();
  const signup = mode === "signup";

  useEffect(() => {
    const token = getPendingInvite();
    if (!token) return;
    let active = true;
    actions
      .previewInvite(token)
      .then((data) => active && setInvite(data))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError("");
    try {
      await actions.signIn(mode, String(form.get("username")).trim(), String(form.get("password")));
    } catch (err) {
      setError(authErrorMessage(err));
      setPending(false);
    }
  }

  async function onGuest() {
    setGuestPending(true);
    setError("");
    try {
      await actions.signInAsGuest();
    } catch (err) {
      setError(authErrorMessage(err));
      setGuestPending(false);
    }
  }

  return (
    <main className="relative flex h-full flex-col overflow-y-auto overscroll-y-contain touch-pan-y bg-[var(--app-canvas)] p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] [-webkit-overflow-scrolling:touch]">
      {!isStandaloneDisplay() && (
        <button
          type="button"
          className="absolute top-[max(1rem,env(safe-area-inset-top))] left-4 flex items-center gap-1 rounded-md px-2 py-1 text-sm text-muted-foreground hover:text-foreground"
          onClick={() => goToSignedOut("/")}
        >
          <ChevronLeftIcon aria-hidden="true" className="size-4" />
          A1 Todo
        </button>
      )}
      <Card className="m-auto w-full max-w-sm rounded-2xl border-border/60 bg-[var(--app-surface)] shadow-sm">
        <CardHeader className="items-center text-center">
          <img src={APP_ICON_URL} alt="" className="mb-2 size-10" />
          <CardTitle className="text-xl tracking-tight">{signup ? t("auth.createAccount", locale) : t("auth.welcome", locale)}</CardTitle>
          <CardDescription>{t("auth.subtitle", locale)}</CardDescription>
        </CardHeader>
        <CardContent>
          {invite && (
            <div className="mb-4 flex items-center gap-2.5 rounded-lg border bg-muted/50 px-3 py-2 text-xs">
              <UsersIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <p className="min-w-0 text-muted-foreground">
                Sign in or create an account to join <span className="font-medium text-foreground">“{invite.projectName}”</span>{" "}
                shared by @{invite.ownerUsername}.
              </p>
            </div>
          )}
          <form onSubmit={onSubmit} className="flex flex-col gap-4">
            <Field name="username">
              <FieldLabel className="font-medium">{t("auth.username", locale)}</FieldLabel>
              <Input required maxLength={32} autoComplete="username" autoCapitalize="none" spellCheck={false} className="h-10 md:h-9" />
            </Field>
            <Field>
              <FieldLabel className="font-medium">{t("auth.password", locale)}</FieldLabel>
              <PasswordInput name="password" required autoComplete={signup ? "new-password" : "current-password"}>
                <PasswordInputControl minLength={8} className="h-10 md:h-9" />
                <PasswordInputToggle aria-label={t("password.show", locale)} />
              </PasswordInput>
              {signup && <FieldDescription className="text-muted-foreground">{locale === "es" ? "Al menos 8 caracteres." : "At least 8 characters."}</FieldDescription>}
              {!signup && resetEnabled && (
                <button
                  type="button"
                  className="self-end text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  onClick={() => goToSignedOut("/forgot-password")}
                >
                  {t("auth.forgot", locale)}
                </button>
              )}
            </Field>
            {error && (
              <p
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/8 px-3 py-2 text-sm text-destructive"
              >
                <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>{error}</span>
              </p>
            )}
            <Button type="submit" disabled={pending || guestPending} focusableWhenDisabled className="h-10 w-full rounded-xl md:h-9 md:rounded-md">
              {signup ? t("auth.createAccountBtn", locale) : t("auth.signIn", locale)}
            </Button>
          </form>
          <div className="my-4 flex items-center gap-3 text-xs text-muted-foreground uppercase">
            <span className="h-px flex-1 bg-border" />
            {locale === "es" ? "o" : "or"}
            <span className="h-px flex-1 bg-border" />
          </div>
          <Button
            variant="outline"
            className="h-10 w-full rounded-xl md:h-9 md:rounded-md"
            pendingAnnouncement="Creating guest account"
            disabled={guestPending || pending}
            focusableWhenDisabled
            onClick={() => void onGuest()}
          >
            <UserRoundIcon />
            {t("auth.tryGuest", locale)}
          </Button>
          <p className="mt-1.5 text-center text-xs text-muted-foreground">{t("auth.guestNote", locale)}</p>
          <p className="mt-4 text-center text-sm text-muted-foreground">
            {signup ? (locale === "es" ? "¿Ya tenés una cuenta?" : "Already have an account?") : locale === "es" ? "¿Primera vez acá?" : "New here?"}{" "}
            <button
              type="button"
              className="font-medium text-foreground underline underline-offset-4"
              onClick={() => {
                setMode(signup ? "login" : "signup");
                setError("");
              }}
            >
              {signup ? t("auth.signIn", locale) : t("auth.createAccountBtn", locale)}
            </button>
          </p>
        </CardContent>
      </Card>
    </main>
  );
}

/** Whether this server can email reset links (GET /api/password-reset); false until it answers. */
function usePasswordResetEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    api<{ enabled: boolean }>("GET", "/api/password-reset")
      .then((data) => active && setEnabled(data.enabled))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  return enabled;
}
