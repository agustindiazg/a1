import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/react/radio";
import { Select, SelectContent, SelectItem, SelectItemIndicator, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { BanIcon, CheckIcon, ChevronDownIcon, SmilePlusIcon, XIcon } from "lucide-react";
import { completedModes, runListAction } from "@/components/ListMenu";
import { Button, buttonVariants } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { t, tf, useLocale } from "@/lib/i18n";
import { LIST_EMOJIS, listColorKey, listColorVar, parseListIcon } from "@/lib/list-style";
import { actions, listUpdateError, prefsOf, profileOf, useStore } from "@/lib/store";
import { cn } from "@/lib/utils";
import {
  DEFAULT_COMPLETED_MODE,
  LIST_COLORS,
  type CompletedMode,
  type InvitePolicy,
  type List,
  type ListColor,
  type ListUpdate,
} from "../../../shared/types.ts";

type Props = { list: List; open: boolean; onOpenChange: (open: boolean) => void; onClosed?: () => void };

/**
 * Shared settings (name, icon, color, who can invite) and this user's own settings for one list.
 * Every change applies right away, like the list menu; the name saves on Enter, on blur and on close.
 */
export function ListSettingsDialog({ list, open, onOpenChange, onClosed }: Props) {
  const { user } = useStore(); // also re-renders when prefs change
  const locale = useLocale();
  const isOwner = list.ownerId === user?.id;
  const shared = list.members.length > 1;
  const [name, setName] = useState(list.name);
  const [nameError, setNameError] = useState("");
  const [error, setError] = useState("");
  const isOpen = useRef(open);
  isOpen.current = open;
  const ids = useId();

  async function save(patch: ListUpdate) {
    setError("");
    try {
      await actions.updateList(list.id, patch, { toast: false });
    } catch (err) {
      // Closed meanwhile: there's nowhere inline to say it.
      if (isOpen.current) setError(listUpdateError(err, patch));
      else toast.error(listUpdateError(err, patch));
    }
  }

  function commitName() {
    const next = name.trim();
    if (!next) {
      setNameError(t("listSettings.nameRequired", locale));
      return;
    }
    setNameError("");
    if (next !== list.name) void save({ name: next });
  }

  const owner = profileOf(list.ownerId);
  const ownerName = owner ? `@${owner.username}` : t("common.deletedUser", locale);

  return (
    <Dialog
      open={open}
      onOpenChangeComplete={(next) => !next && onClosed?.()}
      onOpenChange={(next) => {
        if (!next && name.trim() && name.trim() !== list.name) void save({ name: name.trim() });
        onOpenChange(next);
        if (next) setName(list.name);
        else {
          setError("");
          setNameError("");
        }
      }}
    >
      <DialogBackdrop />
      <DialogContent initialFocus={matchMedia("(pointer: coarse)").matches ? "content" : undefined} className="gap-5">
        <div className="flex flex-col gap-1.5">
          <DialogTitle className="text-lg font-semibold">{t("listSettings.title", locale)}</DialogTitle>
          <DialogDescription className="text-muted-foreground">{tf("listSettings.desc", { name: list.name }, locale)}</DialogDescription>
        </div>

        <Group id={`${ids}-everyone`} title={t("listSettings.forEveryone", locale)} hint={t("listSettings.forEveryoneHint", locale)}>
          <Field name="name" invalid={nameError ? true : undefined} className="flex flex-col gap-1.5">
            <FieldLabel className="text-sm font-medium">{t("listSettings.name", locale)}</FieldLabel>
            <Input
              value={name}
              onChange={(e) => (setName(e.currentTarget.value), setNameError(""))}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                commitName();
              }}
              required
              maxLength={100}
              autoComplete="off"
              className="h-9 text-base sm:text-sm"
            />
            {nameError && (
              <FieldError match aria-live="polite" className="text-xs text-destructive">
                {nameError}
              </FieldError>
            )}
          </Field>

          <IconPicker icon={list.icon} onChange={(icon) => void save({ icon })} />

          <ColorPicker color={list.color} onChange={(color) => void save({ color })} />

          <Field className="flex flex-col gap-2">
            <FieldLabel className="text-sm font-medium">{t("listSettings.whoCanInvite", locale)}</FieldLabel>
            <RadioGroup<InvitePolicy>
              value={list.invitePolicy}
              readOnly={!isOwner}
              onValueChange={(value) => value && value !== list.invitePolicy && void save({ invitePolicy: value })}
              className="gap-2"
              aria-describedby={isOwner ? undefined : `${ids}-invite-note`}
            >
              <PolicyOption value="members" label={t("listSettings.inviteMembers", locale)} hint={t("listSettings.inviteMembersHint", locale)} />
              <PolicyOption
                value="owner"
                label={isOwner ? t("listSettings.inviteOwner", locale) : tf("listSettings.inviteOwnerOther", { name: ownerName }, locale)}
                hint={t("listSettings.inviteOwnerHint", locale)}
              />
            </RadioGroup>
            <p id={`${ids}-invite-note`} className="text-xs text-muted-foreground">
              {isOwner
                ? t("listSettings.inviteLinksNote", locale)
                : tf("listSettings.inviteReadOnly", { name: ownerName }, locale)}
            </p>
          </Field>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </Group>

        <Group id={`${ids}-me`} title={t("listSettings.justForMe", locale)} hint={t("listSettings.justForMeHint", locale)}>
          <CompletedSelect list={list} />
          <div className="flex flex-col divide-y rounded-lg border">
            {shared && (
              <>
                <SwitchRow
                  label={t("listSettings.push", locale)}
                  checked={Boolean(prefsOf(list.id).push)}
                  onChange={() => void actions.toggleListPush(list.id)}
                />
                <SwitchRow
                  label={t("list.muteAlerts", locale)}
                  checked={Boolean(prefsOf(list.id).muted)}
                  onChange={() => void runListAction(list, "toggle-mute")}
                />
              </>
            )}
            <SwitchRow
              label={t("listSettings.archived", locale)}
              hint={t("listSettings.archivedHint", locale)}
              checked={Boolean(prefsOf(list.id).archived)}
              onChange={() => void runListAction(list, "toggle-archive")}
            />
          </div>
        </Group>

        <div className="flex justify-end">
          <DialogClose className={buttonVariants({ variant: "outline" })}>{t("listSettings.done", locale)}</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Group({ id, title, hint, children }: { id: string; title: string; hint: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4">
      <div className="flex flex-col gap-0.5 border-b pb-2">
        <h3 id={id} className="text-[0.6875rem] font-semibold tracking-wide text-muted-foreground uppercase">
          {title}
        </h3>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      {children}
    </section>
  );
}

function PolicyOption({ value, label, hint }: { value: InvitePolicy; label: string; hint: string }) {
  return (
    <Field className="flex-row items-start gap-2.5">
      <Radio value={value} className="mt-0.5">
        <RadioIndicator />
      </Radio>
      <div className="flex flex-col gap-0.5">
        <FieldLabel className="text-sm">{label}</FieldLabel>
        <FieldDescription className="text-xs text-muted-foreground">{hint}</FieldDescription>
      </div>
    </Field>
  );
}

function IconPicker({ icon, onChange }: { icon: string | null; onChange: (icon: string | null) => void }) {
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [typedError, setTypedError] = useState("");
  const labelId = useId();

  function pick(next: string | null) {
    if (next !== icon) onChange(next);
    setOpen(false);
  }

  function applyTyped() {
    const emoji = parseListIcon(typed);
    if (!emoji) {
      setTypedError(t("listSettings.notEmoji", locale));
      return;
    }
    pick(emoji);
  }

  return (
    <div className="flex flex-col gap-1.5">
      <span id={labelId} className="text-sm font-medium">
        {t("listSettings.icon", locale)}
      </span>
      <div className="flex items-center gap-2">
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            setTyped("");
            setTypedError("");
          }}
        >
          <PopoverTrigger
            aria-labelledby={`${labelId} ${labelId}-value`}
            className={buttonVariants({ variant: "outline", className: "h-9 min-w-24 justify-start gap-2 px-2.5" })}
          >
            {icon ? (
              <span aria-hidden="true" className="text-lg leading-none">
                {icon}
              </span>
            ) : (
              <SmilePlusIcon aria-hidden="true" className="text-muted-foreground" />
            )}
            <span id={`${labelId}-value`} className={cn("text-sm", icon ? "sr-only" : "text-muted-foreground")}>
              {icon ?? t("listSettings.noIcon", locale)}
            </span>
            <ChevronDownIcon aria-hidden="true" className="ml-auto text-muted-foreground" />
          </PopoverTrigger>
          <PopoverContent align="start" collisionPadding={8} className="flex w-[min(19rem,calc(100vw-2rem))] flex-col gap-3 p-3">
            <PopoverTitle className="text-sm font-medium">{t("listSettings.chooseIcon", locale)}</PopoverTitle>
            <div className="grid grid-cols-8 gap-0.5">
              {LIST_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  aria-pressed={emoji === icon}
                  onClick={() => pick(emoji)}
                  className={cn(
                    "flex aspect-square items-center justify-center rounded-md text-xl leading-none outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring",
                    emoji === icon && "bg-muted ring-1 ring-border",
                  )}
                >
                  {emoji}
                </button>
              ))}
            </div>
            <Field invalid={typedError ? true : undefined} className="flex flex-col gap-1.5">
              <FieldLabel className="text-xs text-muted-foreground">{t("listSettings.pasteEmoji", locale)}</FieldLabel>
              <div className="flex gap-1.5">
                <Input
                  value={typed}
                  onChange={(e) => (setTyped(e.currentTarget.value), setTypedError(""))}
                  onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    applyTyped();
                  }}
                  maxLength={16}
                  autoComplete="off"
                  className="h-8 min-w-0 flex-1 text-base sm:text-sm"
                />
                <Button type="button" size="sm" variant="outline" className="h-8" onClick={applyTyped}>
                  {t("listSettings.useEmoji", locale)}
                </Button>
              </div>
              {typedError && (
                <FieldError match aria-live="polite" className="text-xs text-destructive">
                  {typedError}
                </FieldError>
              )}
            </Field>
            {icon && (
              <PopoverClose
                onClick={() => onChange(null)}
                className={buttonVariants({ variant: "ghost", size: "sm", className: "justify-start text-muted-foreground" })}
              >
                <XIcon aria-hidden="true" />
                {t("listSettings.removeIcon", locale)}
              </PopoverClose>
            )}
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}

function ColorPicker({ color, onChange }: { color: ListColor | null; onChange: (color: ListColor | null) => void }) {
  const locale = useLocale();
  const current = color ? t(listColorKey[color], locale) : t("listSettings.noColor", locale);
  const swatch =
    "size-8 rounded-full border-transparent outline-none ring-offset-2 ring-offset-background focus-visible:ring-[3px] focus-visible:ring-ring data-checked:ring-2 data-checked:ring-foreground";
  return (
    <Field className="flex flex-col gap-2">
      <FieldLabel className="text-sm font-medium">
        {t("listSettings.color", locale)}
        <span aria-hidden="true" className="font-normal text-muted-foreground"> · {current}</span>
      </FieldLabel>
      <RadioGroup
        value={color ?? "none"}
        onValueChange={(value) => {
          const next = value === "none" || value === null ? null : (value as ListColor);
          if (next !== color) onChange(next);
        }}
        className="flex flex-row flex-wrap gap-2.5"
      >
        <Radio value="none" aria-label={t("listSettings.noColor", locale)} title={t("listSettings.noColor", locale)} className={cn(swatch, "border-input bg-background text-muted-foreground")}>
          <BanIcon aria-hidden="true" className="size-4" />
        </Radio>
        {LIST_COLORS.map((c) => (
          <Radio
            key={c}
            value={c}
            aria-label={t(listColorKey[c], locale)}
            title={t(listColorKey[c], locale)}
            className={swatch}
            style={{ background: listColorVar(c) }}
          >
            <RadioIndicator className="flex size-auto items-center justify-center bg-transparent">
              <CheckIcon aria-hidden="true" className="size-4 text-background" strokeWidth={3} />
            </RadioIndicator>
          </Radio>
        ))}
      </RadioGroup>
    </Field>
  );
}

function CompletedSelect({ list }: { list: List }) {
  const { user } = useStore();
  const locale = useLocale();
  const override = prefsOf(list.id).completed ?? null;
  const defaultMode = user?.defaultCompleted ?? DEFAULT_COMPLETED_MODE;
  const defaultShort = t(completedModes.find((m) => m.value === defaultMode)!.shortKey, locale);
  const items = [
    { value: "default", label: tf("completed.useDefault", { mode: defaultShort }, locale) },
    ...completedModes.map((m) => ({ value: m.value, label: t(m.labelKey, locale) })),
  ];
  return (
    <Field className="flex flex-col gap-1.5">
      <FieldLabel className="text-sm font-medium">{t("list.completedTasks", locale)}</FieldLabel>
      <Select
        items={items}
        value={override ?? "default"}
        onValueChange={(value) =>
          value && void actions.setListPrefs(list.id, { completed: value === "default" ? null : (value as CompletedMode) })
        }
      >
        <SelectTrigger className={buttonVariants({ variant: "outline", className: "h-9 w-full justify-between font-normal" })}>
          <SelectValue />
          <ChevronDownIcon aria-hidden="true" className="text-muted-foreground" />
        </SelectTrigger>
        <SelectContent collisionPadding={8}>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
              <SelectItemIndicator className="ml-auto">
                <CheckIcon aria-hidden="true" className="size-4" />
              </SelectItemIndicator>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

function SwitchRow({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: () => void }) {
  return (
    <Field className="flex-row items-center justify-between gap-4 px-3 py-2.5">
      <div className="flex flex-col gap-0.5">
        <FieldLabel className="text-sm">{label}</FieldLabel>
        {hint && <FieldDescription className="text-xs text-muted-foreground">{hint}</FieldDescription>}
      </div>
      <Switch checked={checked} onCheckedChange={(next) => next !== checked && onChange()}>
        <SwitchThumb />
      </Switch>
    </Field>
  );
}
