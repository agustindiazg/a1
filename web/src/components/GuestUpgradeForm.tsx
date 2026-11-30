import { useRef, useState, type FormEvent } from "react";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from "@ui-sdk/react/password-input";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { isStatus, messageOf, usernameProblem } from "@/lib/account-errors";
import { t, tf, useLocale } from "@/lib/i18n";
import { actions } from "@/lib/store";
import { cn } from "@/lib/utils";
import { PASSWORD_MIN, USERNAME_MAX, type Me } from "../../../shared/types.ts";

type GuestUpgradeFormProps = {
  /** Called once the guest account has a username and password. */
  onSaved: (me: Me) => void;
  /** Lets a submit button outside the form (via `form={id}`) reflect the request in flight. */
  onSavingChange?: (saving: boolean) => void;
  /** Set with `hideSubmit` when the submit button lives elsewhere, e.g. a fixed footer. */
  id?: string;
  hideSubmit?: boolean;
  className?: string;
};

/** Username, password and optional email that turn the current guest into a regular account. */
export function GuestUpgradeForm({ onSaved, onSavingChange, id, hideSubmit, className }: GuestUpgradeFormProps) {
  const locale = useLocale();
  const [username, setUsername] = useState("");
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [password, setPassword] = useState("");
  const [passwordTouched, setPasswordTouched] = useState(false);
  const [email, setEmail] = useState("");
  const [usernameTaken, setUsernameTaken] = useState<string | null>(null);
  const [emailTaken, setEmailTaken] = useState<string | null>(null);
  const [formError, setFormError] = useState("");
  const [saving, setSavingState] = useState(false);
  const setSaving = (next: boolean) => {
    setSavingState(next);
    onSavingChange?.(next);
  };
  const usernameInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);

  const nextUsername = username.trim();
  const usernameError = usernameTaken ?? (usernameTouched ? usernameProblem(nextUsername) : null);
  const passwordError = passwordTouched && password.length < PASSWORD_MIN ? tf("val.passwordMin", { min: PASSWORD_MIN }) : null;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (usernameProblem(nextUsername)) {
      setUsernameTouched(true);
      usernameInput.current?.focus();
      return;
    }
    if (password.length < PASSWORD_MIN) {
      setPasswordTouched(true);
      passwordInput.current?.focus();
      return;
    }
    if (emailInput.current && !emailInput.current.checkValidity()) {
      event.currentTarget.requestSubmit(); // let the field show its own typeMismatch error
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      const me = await actions.upgradeGuest({ username: nextUsername, password, email: email.trim() || null });
      toast.success(tf("guestSave.saved", { username: me.username }));
      onSaved(me);
    } catch (err) {
      if (isStatus(err, 409)) {
        const message = err instanceof Error ? err.message : "";
        if (/email/i.test(message)) {
          setEmailTaken(t("val.emailTaken"));
          emailInput.current?.focus();
        } else {
          setUsernameTaken(t("val.usernameTaken"));
          usernameInput.current?.focus();
        }
      } else {
        setFormError(messageOf(err, t("common.saveError")));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form id={id} onSubmit={onSubmit} className={cn("flex flex-col gap-4", className)}>
      <Field name="username" invalid={usernameError ? true : undefined}>
        <FieldLabel className="text-sm font-medium">{t("profile.username", locale)}</FieldLabel>
        <div className="relative sm:max-w-sm">
          <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">
            @
          </span>
          <Input
            ref={usernameInput}
            value={username}
            onChange={(e) => {
              setUsername(e.currentTarget.value);
              setUsernameTouched(true);
              setUsernameTaken(null);
            }}
            required
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={USERNAME_MAX}
            className="h-9 w-full pl-7 text-base sm:text-sm"
          />
        </div>
        {usernameError && (
          <FieldError match aria-live="polite" className="text-sm text-destructive">
            {usernameError}
          </FieldError>
        )}
      </Field>
      <Field name="password" invalid={passwordError ? true : undefined}>
        <FieldLabel className="text-sm font-medium">{t("auth.password", locale)}</FieldLabel>
        <PasswordInput value={password} onValueChange={setPassword} required autoComplete="new-password" className="sm:max-w-sm">
          <PasswordInputControl
            ref={passwordInput}
            onBlur={() => password && setPasswordTouched(true)}
            className="h-9 text-base sm:text-sm"
          />
          <PasswordInputToggle aria-label={t("password.show")} />
        </PasswordInput>
        <FieldDescription className="text-xs text-muted-foreground">
          {tf("val.passwordMin", { min: PASSWORD_MIN }, locale)}
        </FieldDescription>
        {passwordError && (
          <FieldError match aria-live="polite" className="text-sm text-destructive">
            {passwordError}
          </FieldError>
        )}
      </Field>
      <Field name="email" invalid={emailTaken ? true : undefined}>
        <FieldLabel className="text-sm font-medium">{t("account.email", locale)}</FieldLabel>
        <Input
          ref={emailInput}
          type="email"
          value={email}
          onChange={(e) => {
            setEmail(e.currentTarget.value);
            setEmailTaken(null);
          }}
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="name@example.com"
          maxLength={254}
          className="h-9 text-base sm:max-w-sm sm:text-sm"
        />
        <FieldDescription className="text-xs text-muted-foreground">{t("account.emailHint", locale)}</FieldDescription>
        <FieldError match="typeMismatch" className="text-sm text-destructive">
          {t("val.emailInvalid", locale)}
        </FieldError>
        {emailTaken && (
          <FieldError match role="alert" className="text-sm text-destructive">
            {emailTaken}
          </FieldError>
        )}
      </Field>
      {formError && (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      )}
      {!hideSubmit && (
        <div>
          <Button type="submit" disabled={saving} focusableWhenDisabled>
            {t("guestSave.submit", locale)}
          </Button>
        </div>
      )}
    </form>
  );
}
