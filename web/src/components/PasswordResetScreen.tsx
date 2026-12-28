import { useState, type FormEvent, type ReactNode } from "react";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from "@ui-sdk/react/password-input";
import { CircleAlertIcon, CircleCheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { isStatus, messageOf } from "@/lib/account-errors";
import { api } from "@/lib/api";
import { APP_ICON_URL } from "@/lib/env";
import { t, tf, useLocale } from "@/lib/i18n";
import { goToSignedOut } from "@/lib/signed-out-nav";
import { PASSWORD_MIN } from "../../../shared/types.ts";

type Outcome = { kind: "error" | "done"; text: string } | null;

const BUTTON = "h-10 w-full rounded-xl md:h-9 md:rounded-md";
const LINK = "font-medium text-foreground underline underline-offset-4";

function fieldText(form: HTMLFormElement, name: string): string {
  const value = new FormData(form).get(name);
  return typeof value === "string" ? value : "";
}

/** "Forgot your password?": `forgot` asks for a link by username or email; `reset` is the page the link opens. */
export function PasswordResetScreen({ step }: { step: "forgot" | "reset" }) {
  const token = new URLSearchParams(location.search).get("token") ?? "";
  const [expired, setExpired] = useState(false);
  const choosing = step === "reset" && token !== "" && !expired;
  return choosing ? <NewPasswordStep token={token} onExpired={() => setExpired(true)} /> : <RequestLinkStep expired={expired} />;
}

function RequestLinkStep({ expired }: { expired: boolean }) {
  const locale = useLocale();
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(expired ? { kind: "error", text: t("reset.expired", locale) } : null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setOutcome(null);
    try {
      await api("POST", "/api/password-reset", { identifier: fieldText(event.currentTarget, "identifier").trim() });
      setOutcome({ kind: "done", text: t("reset.sent", locale) });
    } catch (err) {
      setOutcome({ kind: "error", text: isStatus(err, 503) ? t("reset.unavailable", locale) : messageOf(err, t("err.unknown", locale)) });
    } finally {
      setPending(false);
    }
  }

  return (
    <ResetCard title={t("reset.title", locale)} description={t("reset.desc", locale)} outcome={outcome}>
      {outcome?.kind !== "done" && (
        <form onSubmit={(e) => void onSubmit(e)} className="flex flex-col gap-4">
          <Field name="identifier">
            <FieldLabel className="font-medium">{t("reset.identifier", locale)}</FieldLabel>
            <Input required maxLength={254} autoComplete="username" autoCapitalize="none" spellCheck={false} className="h-10 md:h-9" />
          </Field>
          <Button type="submit" disabled={pending} focusableWhenDisabled className={BUTTON}>
            {t("reset.send", locale)}
          </Button>
        </form>
      )}
    </ResetCard>
  );
}

function NewPasswordStep({ token, onExpired }: { token: string; onExpired: () => void }) {
  const locale = useLocale();
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setOutcome(null);
    try {
      await api("POST", "/api/password-reset/confirm", { token, newPassword: fieldText(event.currentTarget, "password") });
      setOutcome({ kind: "done", text: t("reset.done", locale) });
    } catch (err) {
      // "This reset link has expired or was already used": go back to asking for a new one.
      if (isStatus(err, 400) && err instanceof Error && err.message.toLowerCase().includes("link")) onExpired();
      else setOutcome({ kind: "error", text: messageOf(err, t("err.unknown", locale)) });
    } finally {
      setPending(false);
    }
  }

  return (
    <ResetCard title={t("reset.newTitle", locale)} description={t("reset.newDesc", locale)} outcome={outcome}>
      {outcome?.kind !== "done" && (
        <form onSubmit={(e) => void onSubmit(e)} className="flex flex-col gap-4">
          <Field>
            <FieldLabel className="font-medium">{t("reset.newPassword", locale)}</FieldLabel>
            <PasswordInput name="password" required autoComplete="new-password">
              <PasswordInputControl minLength={PASSWORD_MIN} className="h-10 md:h-9" />
              <PasswordInputToggle aria-label={t("password.show", locale)} />
            </PasswordInput>
            <FieldDescription className="text-muted-foreground">{tf("val.passwordMin", { min: PASSWORD_MIN }, locale)}</FieldDescription>
          </Field>
          <Button type="submit" disabled={pending} focusableWhenDisabled className={BUTTON}>
            {t("reset.save", locale)}
          </Button>
        </form>
      )}
    </ResetCard>
  );
}

function ResetCard({ title, description, outcome, children }: { title: string; description: string; outcome: Outcome; children: ReactNode }) {
  const locale = useLocale();
  return (
    <main className="relative flex h-full flex-col overflow-y-auto overscroll-y-contain touch-pan-y bg-[var(--app-canvas)] p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] [-webkit-overflow-scrolling:touch]">
      <Card className="m-auto w-full max-w-sm rounded-2xl border-border/60 bg-[var(--app-surface)] shadow-sm">
        <CardHeader className="items-center text-center">
          <img src={APP_ICON_URL} alt="" className="mb-2 size-10" />
          <CardTitle className="text-xl tracking-tight">{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {children}
          {outcome && <Notice kind={outcome.kind}>{outcome.text}</Notice>}
          <p className="text-center text-sm text-muted-foreground">
            <button type="button" className={LINK} onClick={() => goToSignedOut("/login")}>
              {t("reset.back", locale)}
            </button>
          </p>
        </CardContent>
      </Card>
    </main>
  );
}

function Notice({ kind, children }: { kind: "error" | "done"; children: ReactNode }) {
  const Icon = kind === "error" ? CircleAlertIcon : CircleCheckIcon;
  const tone = kind === "error" ? "border-destructive/25 bg-destructive/8 text-destructive" : "border-border bg-muted/50 text-foreground";
  return (
    <p role={kind === "error" ? "alert" : "status"} className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${tone}`}>
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}
