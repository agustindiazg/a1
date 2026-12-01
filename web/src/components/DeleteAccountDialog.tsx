import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerDescription, DrawerHandle, DrawerTitle } from "@ui-sdk/react/drawer";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from "@ui-sdk/react/password-input";
import { LoaderCircleIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { UserAvatar } from "@/components/ui/user-avatar";
import { ApiRequestError } from "@/lib/api";
import { t, tf, useLocale, type I18nKey } from "@/lib/i18n";
import { useIsMobile } from "@/lib/media";
import { actions, useStore } from "@/lib/store";
import type { DeletionPreview, Profile } from "../../../shared/types.ts";

type Preview = { status: "loading" } | { status: "error" } | { status: "ready"; data: DeletionPreview };

/** "Ana (@ana)", or "@ana" without a display name: display names aren't unique. */
function nameWithHandle(p: Profile): string {
  return p.displayName?.trim() ? `${p.displayName.trim()} (@${p.username})` : `@${p.username}`;
}

/** A translated template with `{name}` placeholders filled by React nodes (for bold names). */
function fill(template: string, parts: Record<string, ReactNode>): ReactNode {
  return template.split(/(\{\w+\})/g).map((chunk, i) => {
    const key = /^\{(\w+)\}$/.exec(chunk)?.[1];
    return <Fragment key={i}>{key && key in parts ? parts[key] : chunk}</Fragment>;
  });
}

/** Settings › Danger zone › Delete account: says what will happen, then asks for the password (or, for guests, a checkbox). */
export function DeleteAccountDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const locale = useLocale();
  const isMobile = useIsMobile();
  const { user } = useStore();
  const guest = user?.guest ?? false;
  const [preview, setPreview] = useState<Preview>({ status: "loading" });
  const [password, setPassword] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const [formError, setFormError] = useState("");
  const [pending, setPending] = useState(false);
  const passwordInput = useRef<HTMLInputElement>(null);
  const checkbox = useRef<HTMLButtonElement>(null);
  const loadId = useRef(0);

  function loadPreview() {
    const id = ++loadId.current;
    setPreview({ status: "loading" });
    actions.previewDeletion().then(
      (data) => id === loadId.current && setPreview({ status: "ready", data }),
      () => id === loadId.current && setPreview({ status: "error" }),
    );
  }

  // Each opening starts fresh and loads what deleting would do right now.
  useEffect(() => {
    if (!open) return;
    setPassword("");
    setUnderstood(false);
    setWrong(null);
    setFormError("");
    loadPreview();
    return () => {
      loadId.current++;
    };
  }, [open]);

  const valid = guest ? understood : password.length > 0;

  async function submit() {
    if (!valid || pending) return;
    setPending(true);
    setFormError("");
    setWrong(null);
    try {
      await actions.deleteAccount(guest ? undefined : password, preview.status === "ready" ? preview.data.planToken : undefined);
      onOpenChange(false);
      toast.success(t("danger.deleted"));
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 403) {
        setWrong(t("val.wrongPassword"));
        passwordInput.current?.focus();
        passwordInput.current?.select();
      } else if (err instanceof ApiRequestError && err.status === 409) {
        // Something changed (e.g. someone joined a project that would have been deleted): show the new plan.
        setFormError(t("danger.planChanged"));
        loadPreview();
      } else if (err instanceof ApiRequestError && err.status === 429) {
        setFormError(t("err.tooMany"));
      } else {
        setFormError(t("danger.deleteError"));
      }
    } finally {
      setPending(false);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit();
  }

  const formBody = (
    <>
      <PreviewSummary preview={preview} onRetry={loadPreview} />

      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        {guest ? (
          <label className="flex items-start gap-2.5 text-sm font-medium">
            <Checkbox
              ref={checkbox}
              checked={understood}
              onCheckedChange={(checked) => setUnderstood(checked === true)}
              className="mt-0.5 size-4 shrink-0 rounded-[0.25rem]"
            >
              <CheckboxIndicator />
            </Checkbox>
            {t("danger.guestConfirm", locale)}
          </label>
        ) : (
          <>
            {/* Lets password managers fill the right account's password. */}
            <input type="text" name="username" autoComplete="username" value={user?.username ?? ""} readOnly hidden />
            <Field name="password" invalid={wrong ? true : undefined}>
              <FieldLabel className="text-sm font-medium">{t("account.currentPassword", locale)}</FieldLabel>
              <PasswordInput
                value={password}
                onValueChange={(value) => {
                  setPassword(value);
                  setWrong(null);
                }}
                autoComplete="current-password"
              >
                <PasswordInputControl ref={passwordInput} className="h-10 text-base sm:h-9 sm:text-sm" />
                <PasswordInputToggle aria-label={t("password.show", locale)} />
              </PasswordInput>
              <FieldDescription className="text-xs text-muted-foreground">{t("danger.passwordHint", locale)}</FieldDescription>
              {wrong && (
                <FieldError match role="alert" className="text-sm text-destructive">
                  {wrong}
                </FieldError>
              )}
            </Field>
          </>
        )}

        {formError && (
          <p role="alert" className="text-sm text-destructive">
            {formError}
          </p>
        )}

        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          {isMobile ? (
            <DrawerClose type="button" disabled={pending} className={buttonVariants({ variant: "secondary", className: "h-11 rounded-xl" })}>
              {t("common.cancel", locale)}
            </DrawerClose>
          ) : (
            <AlertDialogClose type="button" disabled={pending} className={buttonVariants({ variant: "outline" })}>
              {t("common.cancel", locale)}
            </AlertDialogClose>
          )}
          <Button
            type="submit"
            variant="destructive"
            disabled={!valid}
            focusableWhenDisabled
            aria-busy={pending || undefined}
            pendingAnnouncement={t("danger.deleting", locale)}
            className="h-11 rounded-xl md:h-9 md:rounded-md"
            onClick={(event) => {
              event.preventDefault();
              return submit();
            }}
          >
            {pending && <LoaderCircleIcon aria-hidden="true" className="animate-spin" />}
            {t("danger.delete", locale)}
          </Button>
        </div>
      </form>
    </>
  );

  if (isMobile) {
    return (
      <Drawer
        side="bottom"
        open={open}
        dismissible={!pending}
        onOpenChange={(next) => {
          if (!next && pending) return;
          onOpenChange(next);
        }}
      >
        <DrawerBackdrop className="bg-black/35" />
        <DrawerContent initialFocus="content" className="ios-sheet ios-modal-sheet">
          <div className="flex flex-col items-center pt-2.5 pb-1.5">
            <DrawerHandle aria-label={t("common.cancel", locale)} />
          </div>
          <div className="flex flex-col gap-1 px-5 pt-1 pb-3">
            <DrawerTitle className="text-[20px] leading-snug font-bold tracking-[-0.02em]">{t("danger.deleteTitle", locale)}</DrawerTitle>
            <DrawerDescription className="mt-1 text-[13px] leading-snug text-muted-foreground">{t("danger.deleteIntro", locale)}</DrawerDescription>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-y-contain px-5 pt-1 pb-6">
            {formBody}
          </div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <AlertDialog
      open={open}
      dismissible={!pending}
      pendingAnnouncement={t("danger.deleting", locale)}
      onOpenChange={(next, details) => {
        if (!next && pending) return details.cancel();
        onOpenChange(next);
      }}
    >
      <AlertDialogBackdrop />
      <AlertDialogContent
        initialFocus={() => (guest ? checkbox.current : passwordInput.current)}
        className="flex max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] flex-col gap-4 overflow-y-auto"
      >
        <div className="flex flex-col gap-2">
          <AlertDialogTitle className="text-lg font-semibold">{t("danger.deleteTitle", locale)}</AlertDialogTitle>
          <AlertDialogDescription className="text-sm text-muted-foreground">{t("danger.deleteIntro", locale)}</AlertDialogDescription>
        </div>

        {formBody}
      </AlertDialogContent>
    </AlertDialog>
  );
}

function PreviewSummary({ preview, onRetry }: { preview: Preview; onRetry: () => void }) {
  const locale = useLocale();

  if (preview.status === "loading") {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <LoaderCircleIcon aria-hidden="true" className="size-4 animate-spin" />
        {t("danger.previewLoading", locale)}
      </p>
    );
  }

  if (preview.status === "error") {
    return (
      <div className="flex flex-col items-start gap-2 rounded-lg border border-destructive/40 p-3">
        <p role="alert" className="text-sm text-destructive">
          {t("danger.previewError", locale)}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          {t("common.retry", locale)}
        </Button>
      </div>
    );
  }

  const { transfers, deletes, leaves } = preview.data;
  const shared = transfers.length > 0 || leaves.length > 0;
  const taskCount = (n: number) => (n === 1 ? t("danger.tasksOne", locale) : tf("danger.tasksMany", { n }, locale));

  return (
    <div className="flex flex-col gap-3 rounded-lg border bg-muted/40 p-3 text-sm">
      {transfers.length > 0 && (
        <ul aria-label={t("danger.transfersLabel", locale)} className="flex flex-col gap-1.5">
          {transfers.map((tr) => (
            <li key={tr.projectId} className="flex items-start gap-2">
              <UserAvatar user={tr.to} size="xs" className="-mt-0.5" />
              <span className="min-w-0 break-words">
                {fill(t("danger.transfer", locale), {
                  project: <strong className="font-semibold">{tr.projectName}</strong>,
                  name: <strong className="font-semibold">{nameWithHandle(tr.to)}</strong>,
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {deletes.length > 0 && (
        <Group heading="danger.deletesHeading">
          {deletes.map((d) => (
            <li key={d.projectId} className="flex flex-wrap items-baseline gap-x-1.5">
              <strong className="min-w-0 font-semibold break-words">{d.projectName}</strong>
              <span className="text-muted-foreground">· {taskCount(d.taskCount)}</span>
            </li>
          ))}
        </Group>
      )}
      {leaves.length > 0 && (
        <Group heading="danger.leavesHeading">
          {leaves.map((l) => (
            <li key={l.projectId}>
              <strong className="font-semibold break-words">{l.projectName}</strong>
            </li>
          ))}
        </Group>
      )}
      {shared ? (
        <p className="text-muted-foreground">{t("danger.sharedTasksStay", locale)}</p>
      ) : (
        deletes.length === 0 && <p className="text-muted-foreground">{t("danger.onlyAccount", locale)}</p>
      )}
    </div>
  );
}

function Group({ heading, children }: { heading: I18nKey; children: ReactNode }) {
  const locale = useLocale();
  const id = `delete-preview-${heading}`;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1.5">
      <h3 id={id} className="font-medium">
        {t(heading, locale)}
      </h3>
      <ul className="flex flex-col gap-1.5 pl-1">{children}</ul>
    </section>
  );
}
