import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { UserAvatar } from "@/components/ui/user-avatar";
import { t, useLocale } from "@/lib/i18n";
import { actions, displayName, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { Project } from "../../../shared/types.ts";

type Props = { project: Project; open: boolean; onOpenChange: (open: boolean) => void; onClosed?: () => void };

/** Lets a project owner pick a new owner before leaving a shared project. */
export function TransferOwnerDialog({ project, open, onOpenChange, onClosed }: Props) {
  const { user } = useStore();
  const locale = useLocale();
  const candidates = project.members.filter((m) => m.id !== user?.id);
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
      await actions.leaveProjectAsOwner(project.id, effectiveSelected);
      onOpenChange(false);
      requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-list-heading]")?.focus());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't leave the project");
      setPending(false);
    }
  }

  return (
    <ResponsiveSheet
      open={open}
      onClosed={onClosed}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setError("");
          setPending(false);
        }
      }}
      title={locale === "es" ? `¿Salir de “${project.name}”?` : `Leave "${project.name}"?`}
      description={
        locale === "es"
          ? "Elegí quién quedará como dueño de este proyecto. Vas a perder el acceso hasta que vuelvan a compartirlo con vos."
          : "Choose who will own this project after you leave. You'll lose access until someone shares it with you again."
      }
      closeLabel={t("common.cancel", locale)}
      footer={null}
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-4">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{locale === "es" ? "Nuevo dueño" : "New owner"}</legend>
          <ul className="ios-grouped-card flex flex-col divide-y md:rounded-lg md:border md:bg-transparent">
            {candidates.map((m) => {
              const checked = effectiveSelected === m.id;
              return (
                <li key={m.id}>
                  <label
                    className={cn(
                      "flex cursor-pointer items-center gap-3 px-3.5 py-3 text-sm transition-colors hover:bg-muted/60 md:px-3 md:py-2.5",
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
          <Button type="button" variant="outline" className="hidden sm:inline-flex" onClick={() => onOpenChange(false)}>
            {t("common.cancel", locale)}
          </Button>
          <Button
            type="submit"
            variant="destructive"
            disabled={pending || effectiveSelected === null}
            focusableWhenDisabled
            className="h-11 rounded-xl md:h-9 md:rounded-md"
          >
            {locale === "es" ? "Transferir y salir" : "Transfer & leave"}
          </Button>
        </div>
      </form>
    </ResponsiveSheet>
  );
}
