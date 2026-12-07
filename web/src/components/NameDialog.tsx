import { useState, type FormEvent } from "react";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { t, useLocale } from "@/lib/i18n";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  submitLabel: string;
  initialValue?: string;
  /** Accessible name of the field; defaults to the project name label. */
  fieldLabel?: string;
  maxLength?: number;
  placeholder?: string;
  onSubmit: (name: string) => Promise<void>;
  /** After the dialog has finished closing. */
  onClosed?: () => void;
};

/** A small dialog/drawer that asks for one name: new project, rename project. */
export function NameDialog({ open, onOpenChange, title, submitLabel, initialValue = "", fieldLabel, maxLength = 100, placeholder, onSubmit, onClosed }: Props) {
  const locale = useLocale();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // React bubbles submit through portals; keep it from reaching a form this dialog was opened from.
    event.stopPropagation();
    const name = String(new FormData(event.currentTarget).get("name")).trim();
    if (!name) return;
    setPending(true);
    try {
      await onSubmit(name);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setPending(false);
    }
  }

  return (
    <ResponsiveSheet
      open={open}
      onClosed={onClosed}
      onOpenChange={(next) => {
        onOpenChange(next);
        setError("");
      }}
      title={title}
      closeLabel={t("common.cancel", locale)}
      footer={null}
    >
      {/* key resets the field each time the dialog opens */}
      <form key={String(open)} onSubmit={submit} className="flex flex-col gap-4">
        <Field name="name">
          <FieldLabel className="sr-only">{fieldLabel ?? t("projectSettings.name", locale)}</FieldLabel>
          <Input
            defaultValue={initialValue}
            required
            maxLength={maxLength}
            placeholder={placeholder}
            autoComplete="off"
            className="h-11 rounded-xl bg-[var(--app-surface)] text-base md:h-9 md:rounded-md md:bg-background md:text-sm"
          />
        </Field>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" className="hidden sm:inline-flex" onClick={() => onOpenChange(false)}>
            {t("common.cancel", locale)}
          </Button>
          <Button type="submit" disabled={pending} focusableWhenDisabled className="h-11 rounded-xl md:h-9 md:rounded-md">
            {submitLabel}
          </Button>
        </div>
      </form>
    </ResponsiveSheet>
  );
}
