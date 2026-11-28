import { useState, type FormEvent } from "react";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Button, buttonVariants } from "@/components/ui/button";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  submitLabel: string;
  initialValue?: string;
  onSubmit: (name: string) => Promise<void>;
  /** After the dialog has finished closing. */
  onClosed?: () => void;
};

/** A small dialog that asks for one name: new list, rename list. */
export function NameDialog({ open, onOpenChange, title, submitLabel, initialValue = "", onSubmit, onClosed }: Props) {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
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
    <Dialog open={open} onOpenChangeComplete={(next) => !next && onClosed?.()} onOpenChange={(next) => (onOpenChange(next), setError(""))}>
      <DialogBackdrop />
      <DialogContent>
        <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
        {/* key resets the field each time the dialog opens */}
        <form key={String(open)} onSubmit={submit} className="flex flex-col gap-4">
          <Field name="name">
            <FieldLabel className="sr-only">Name</FieldLabel>
            <Input defaultValue={initialValue} required maxLength={100} autoComplete="off" className="h-9" />
          </Field>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose className={buttonVariants({ variant: "outline" })}>Cancel</DialogClose>
            <Button type="submit" disabled={pending} focusableWhenDisabled>
              {submitLabel}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
