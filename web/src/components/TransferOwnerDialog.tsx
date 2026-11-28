import { useState, type FormEvent } from "react";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { UserAvatar } from "@/components/ui/user-avatar";
import { actions, displayName, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { List } from "../../../shared/types.ts";

type Props = { list: List; open: boolean; onOpenChange: (open: boolean) => void; onClosed?: () => void };

/** Lets a list owner pick a new owner before leaving a shared list. */
export function TransferOwnerDialog({ list, open, onOpenChange, onClosed }: Props) {
  const { user } = useStore();
  const candidates = list.members.filter((m) => m.id !== user?.id);
  const [selected, setSelected] = useState<number | null>(() => candidates[0]?.id ?? null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  const effectiveSelected =
    selected !== null && candidates.some((c) => c.id === selected) ? selected : (candidates[0]?.id ?? null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (effectiveSelected === null) return;
    setPending(true);
    setError("");
    try {
      await actions.leaveListAsOwner(list.id, effectiveSelected);
      onOpenChange(false);
      requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-list-heading]")?.focus());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't leave the list");
      setPending(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChangeComplete={(next) => !next && onClosed?.()}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setError("");
          setPending(false);
        }
      }}
    >
      <DialogBackdrop />
      <DialogContent>
        <div className="flex flex-col gap-1.5">
          <DialogTitle className="text-lg font-semibold">Leave "{list.name}"?</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Choose who will own this list after you leave. You'll lose access until someone shares it with you again.
          </DialogDescription>
        </div>

        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">New owner</legend>
            <ul className="flex flex-col divide-y rounded-lg border">
              {candidates.map((m) => {
                const checked = effectiveSelected === m.id;
                return (
                  <li key={m.id}>
                    <label
                      className={cn(
                        "flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm transition-colors hover:bg-muted/60",
                        checked && "bg-muted/70",
                      )}
                    >
                      <input
                        type="radio"
                        name="newOwner"
                        value={m.id}
                        checked={checked}
                        onChange={() => setSelected(m.id)}
                        className="size-4 accent-primary"
                      />
                      <UserAvatar user={m} size="sm" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-medium">{displayName(m)}</span>
                        <span className="truncate text-xs text-muted-foreground">@{m.username}</span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <DialogClose className={buttonVariants({ variant: "outline" })}>Cancel</DialogClose>
            <Button type="submit" variant="destructive" disabled={pending || effectiveSelected === null} focusableWhenDisabled>
              Transfer &amp; leave
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
