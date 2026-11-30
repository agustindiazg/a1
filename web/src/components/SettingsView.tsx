import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { FileInput, FileInputTrigger } from "@ui-sdk/react/file-input";
import { cropImage } from "@ui-sdk/react/image";
import {
  ImageCropper,
  ImageCropperImage,
  ImageCropperRotate,
  ImageCropperSelection,
  ImageCropperViewport,
  ImageCropperZoom,
  type ImageCrop,
} from "@ui-sdk/react/image-cropper";
import { Input } from "@ui-sdk/react/input";
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from "@ui-sdk/react/password-input";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { Select, SelectContent, SelectItem, SelectItemIndicator, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import {
  BellIcon,
  CameraIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  CircleHelpIcon,
  DownloadIcon,
  KeyRoundIcon,
  KeyboardIcon,
  LaptopIcon,
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  PanelLeftOpenIcon,
  RefreshCwIcon,
  RotateCwIcon,
  ShieldIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  SparklesIcon,
  SunIcon,
  TabletIcon,
  Trash2Icon,
  TriangleAlertIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerDescription, DrawerHandle, DrawerTitle } from "@ui-sdk/react/drawer";
import { AiAssistantsSection } from "@/components/AiAssistantsSection";
import { ApiTokensSection } from "@/components/ApiTokensSection";
import { DeleteAccountDialog } from "@/components/DeleteAccountDialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/components/ui/toaster";
import { UserAvatar } from "@/components/ui/user-avatar";
import { api, ApiRequestError } from "@/lib/api";
import type { Density, Theme } from "@/lib/appearance";
import { setLocale, t, tf, useLocale, type I18nKey, type Locale } from "@/lib/i18n";
import { disablePushSubscription, ensurePushSubscription, getPushStatus, type PushStatus } from "@/lib/push";
import { applyPwaUpdate, checkForPwaUpdate, usePwaUpdate } from "@/lib/pwa-update";
import { SETTINGS_SECTIONS, type SettingsSection } from "@/lib/router";
import { toggleSidebarKeepingFocus, useSidebarCollapsed } from "@/lib/sidebar";
import { actions, useStore } from "@/lib/store";
import { parseUserAgent } from "@/lib/user-agent";
import { cn } from "@/lib/utils";
import {
  AVATAR_MAX_BYTES,
  AVATAR_SIZE,
  AVATAR_TYPES,
  DEFAULT_COMPLETED_MODE,
  DISPLAY_NAME_MAX,
  GUEST_PREFIX,
  PASSWORD_MIN,
  USERNAME_MAX,
  USERNAME_PATTERN,
  type CompletedMode,
  type Me,
  type SessionInfo,
  type StartView,
} from "../../../shared/types.ts";

const sectionIcons: Record<SettingsSection, LucideIcon> = {
  profile: UserRoundIcon,
  account: ShieldIcon,
  devices: LaptopIcon,
  notifications: BellIcon,
  ai: SparklesIcon,
  tokens: KeyRoundIcon,
  preferences: SlidersHorizontalIcon,
  help: CircleHelpIcon,
  danger: TriangleAlertIcon,
};

const sectionId = (section: SettingsSection) => `settings-${section}`;

/** Scrolls a section into view and puts focus on its heading, so screen readers land there too. */
function goToSection(section: SettingsSection | null): void {
  requestAnimationFrame(() => {
    const target = section
      ? document.querySelector<HTMLElement>(`#${sectionId(section)} h2`)
      : document.querySelector<HTMLElement>("[data-settings-heading]");
    if (!target) return;
    // Scroll only <main> (scrollIntoView would also scroll the document), clearing the fixed/sticky top bar on phones.
    const box = target.closest("section");
    const main = target.closest("main");
    if (box && main) {
      const bar = document.querySelector<HTMLElement>("[data-settings-bar], .ios-mobile-topbar");
      const barPos = bar ? getComputedStyle(bar).position : "";
      const navHeight = bar && (barPos === "fixed" || barPos === "sticky") ? bar.offsetHeight : 0;
      main.scrollTop += box.getBoundingClientRect().top - main.getBoundingClientRect().top - navHeight - 16;
    }
    target.focus({ preventScroll: true });
  });
}

const isStatus = (err: unknown, status: number) => err instanceof ApiRequestError && err.status === status;
/**
 * A localized message for a failed request. Server messages are English, so known errors are
 * mapped to translated text by status (and a hint from the message); anything else uses `fallback`.
 */
function messageOf(err: unknown, fallback: string): string {
  if (!(err instanceof ApiRequestError)) return fallback;
  const msg = err.message.toLowerCase();
  switch (err.status) {
    case 429: return t("err.tooMany");
    case 401: return t("val.wrongPassword");
    case 413: return t("err.photoTooBig");
    case 415: return t("err.photoType");
    case 409:
      if (msg.includes("another device")) return t("err.alreadySaved");
      return msg.includes("email") ? t("val.emailTaken") : t("val.usernameTaken");
    case 400:
      if (msg.includes("email")) return t("val.emailInvalid");
      if (msg.includes("display name")) return msg.includes("@") ? t("val.displayNameAt") : t("val.displayNameChars");
      if (msg.includes("reserved")) return t("val.usernameGuest");
      if (msg.includes("letter or number")) return t("val.usernameNoAlnum");
      if (msg.includes("username")) return t("val.usernameChars");
      if (msg.includes("password")) return tf("val.passwordMin", { min: PASSWORD_MIN });
      return fallback;
    default:
      return fallback;
  }
}

/** Same rules as the server, counted the same way (characters, not UTF-16 units). */
function displayNameProblem(value: string): string | null {
  if ([...value].length > DISPLAY_NAME_MAX) return tf("val.tooLong", { max: DISPLAY_NAME_MAX });
  if (/\p{Cf}/u.test(value)) return t("val.displayNameChars");
  if (value.startsWith("@")) return t("val.displayNameAt");
  return null;
}

function usernameProblem(value: string): string | null {
  if (!value) return t("val.usernameRequired");
  if (value.length > USERNAME_MAX) return tf("val.tooLong", { max: USERNAME_MAX });
  if (!USERNAME_PATTERN.test(value)) return t("val.usernameChars");
  if (value.toLowerCase().startsWith(GUEST_PREFIX) || /^guest[_.-]/i.test(value)) return t("val.usernameGuest");
  if (!/[a-z0-9]/i.test(value)) return t("val.usernameNoAlnum");
  return null;
}

// ---------- page ----------

/** /settings: all sections visible on one scrollable page, with native iOS header & inset grouped cards on phones. */
export function SettingsView() {
  const { user, settingsSection } = useStore();
  const locale = useLocale();
  const sidebarCollapsed = useSidebarCollapsed();
  // Bumped after a password change so the Devices list reloads (other sessions were signed out).
  const [devicesVersion, setDevicesVersion] = useState(0);
  const [guestSignOutOpen, setGuestSignOutOpen] = useState(false);

  useEffect(() => goToSection(settingsSection), [settingsSection]);

  if (!user) return null;

  const title = (section: SettingsSection): I18nKey =>
    section === "account" && user.guest ? "settings.saveAccount" : (`settings.${section}` as I18nKey);

  // Desktop side navigation (lg+). On phones all sections stay cleanly scrollable without a cramped chip strip.
  const sectionNav = (className: string) => (
    <nav aria-label={t("settings.nav", locale)} className={className}>
      <ul className="flex flex-col gap-1">
        {SETTINGS_SECTIONS.map((section) => {
          const Icon = sectionIcons[section];
          const active = settingsSection === section;
          return (
            <li key={section} className="shrink-0">
              <a
                href={`/settings/${section}`}
                aria-current={active ? "location" : undefined}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
                  event.preventDefault();
                  actions.openSettings(section);
                  goToSection(section);
                }}
                className={cn(
                  "flex h-8 items-center gap-2 rounded-lg px-2.5 text-sm whitespace-nowrap text-muted-foreground no-underline transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-inset",
                  active && "sidebar-nav-active",
                  section === "danger" && "lg:mt-2",
                )}
              >
                <Icon aria-hidden="true" className="size-4 shrink-0" />
                {t(title(section), locale)}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );

  return (
    <div className="task-view mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 pt-0 pb-10 md:gap-6 md:px-8 md:py-10">
      {/* Mobile: fixed floating Liquid Glass < Profile back pill */}
      <div className="ios-mobile-topbar flex items-center justify-between gap-2 md:hidden">
        <button
          type="button"
          onClick={actions.closeSettings}
          className="ios-glass-pill liquid-glass"
        >
          <ChevronLeftIcon aria-hidden="true" className="size-5 stroke-[2.15]" />
          <span>{t("nav.profile", locale)}</span>
        </button>
      </div>

      <header className="flex items-center gap-2">
        {sidebarCollapsed && (
          <Button
            variant="ghost"
            size="icon"
            data-sidebar-toggle="expand"
            aria-label={t("sidebar.show")}
            title={`${t("sidebar.show")} (⌘B)`}
            onClick={toggleSidebarKeepingFocus}
            className="-ml-2 hidden md:inline-flex"
          >
            <PanelLeftOpenIcon />
          </Button>
        )}
        <h1
          tabIndex={-1}
          data-settings-heading
          className="text-[32px] leading-[1.12] font-bold tracking-[-0.03em] outline-none md:text-[28px] md:font-semibold md:tracking-[-0.025em]"
        >
          {t("settings.title", locale)}
        </h1>
      </header>

      <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[11rem_minmax(0,1fr)] lg:items-start lg:gap-8">
        {sectionNav("sticky top-10 hidden lg:block")}

        <div className="flex min-w-0 flex-col gap-6">
          <SettingsCard section="profile" title={t("settings.profile", locale)} description={t("profile.desc", locale)}>
            <ProfileSection me={user} />
          </SettingsCard>
          <SettingsCard
            section="account"
            title={t(title("account"), locale)}
            description={user.guest ? t("guestSave.desc", locale) : t("account.desc", locale)}
          >
            {user.guest ? (
              <GuestUpgradeSection />
            ) : (
              <AccountSection me={user} onPasswordChanged={() => setDevicesVersion((v) => v + 1)} />
            )}
          </SettingsCard>
          <SettingsCard section="devices" title={t("settings.devices", locale)} description={t("devices.desc", locale)}>
            <DevicesSection version={devicesVersion} />
          </SettingsCard>
          <SettingsCard section="notifications" title={t("settings.notifications", locale)} description={t("notifications.desc", locale)}>
            <NotificationsSection />
          </SettingsCard>
          <SettingsCard section="ai" title={t("settings.ai", locale)} description={t("ai.desc", locale)}>
            <AiAssistantsSection />
          </SettingsCard>
          <SettingsCard section="tokens" title={t("settings.tokens", locale)} description={t("tokens.desc", locale)}>
            <ApiTokensSection />
          </SettingsCard>
          <SettingsCard section="preferences" title={t("settings.preferences", locale)} description={t("prefs.desc", locale)}>
            <PreferencesSection />
          </SettingsCard>
          <SettingsCard section="help" title={t("settings.help", locale)} description={t("help.desc", locale)}>
            <HelpSection />
          </SettingsCard>
          <SettingsCard section="danger" title={t("settings.danger", locale)} description={t("danger.desc", locale)} danger>
            <DangerSection />
          </SettingsCard>

          {/* Mobile Sign out row at the bottom of Settings */}
          <div className="ios-grouped-card md:hidden">
            <button
              type="button"
              onClick={() => (user.guest ? setGuestSignOutOpen(true) : void actions.signOut())}
              className="flex min-h-[50px] w-full items-center justify-center gap-2 px-4 py-3 text-[16px] font-medium text-destructive active:bg-muted/50"
            >
              <LogOutIcon aria-hidden="true" className="size-4.5" />
              <span>{t("account.signOut", locale)}</span>
            </button>
          </div>
        </div>
      </div>

      <Drawer side="bottom" open={guestSignOutOpen} onOpenChange={setGuestSignOutOpen}>
        <DrawerBackdrop className="bg-black/35" />
        <DrawerContent className="ios-sheet ios-modal-sheet">
          <div className="flex flex-col items-center pt-2.5 pb-1.5">
            <DrawerHandle aria-label={t("common.cancel", locale)} />
          </div>
          <div className="flex flex-col gap-4 px-5 pt-2 pb-6">
            <div className="flex flex-col gap-1.5 text-center">
              <DrawerTitle className="text-[18px] font-semibold tracking-tight">{t("guest.signOutTitle", locale)}</DrawerTitle>
              <DrawerDescription className="text-[14px] leading-relaxed text-muted-foreground">
                {tf("guest.signOutBody", { name: `@${user.username}` }, locale)}
              </DrawerDescription>
            </div>
            <div className="flex flex-col gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  setGuestSignOutOpen(false);
                  actions.openSettings("account");
                }}
                className={buttonVariants({ variant: "default", className: "h-12 w-full rounded-2xl text-[16px] font-semibold" })}
              >
                {t("guest.saveAccount", locale)}
              </button>
              <button
                type="button"
                onClick={() => {
                  setGuestSignOutOpen(false);
                  void actions.signOut();
                }}
                className={buttonVariants({ variant: "destructive", className: "h-12 w-full rounded-2xl text-[16px] font-semibold" })}
              >
                {t("guest.signOutAnyway", locale)}
              </button>
              <DrawerClose className={buttonVariants({ variant: "secondary", className: "h-12 w-full rounded-2xl text-[16px] font-medium" })}>
                {t("common.cancel", locale)}
              </DrawerClose>
            </div>
          </div>
        </DrawerContent>
      </Drawer>
    </div>
  );
}

function SettingsCard({
  section,
  title,
  description,
  danger = false,
  children,
}: {
  section: SettingsSection;
  title: string;
  description: string;
  danger?: boolean;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section id={sectionId(section)} aria-labelledby={headingId} className="flex flex-col gap-2">
      {/* Mobile: iOS inset grouped section header above the card; Desktop: header inside bordered card */}
      <div className="flex flex-col gap-0.5 px-2 md:hidden">
        <h2
          id={headingId}
          tabIndex={-1}
          className={cn(
            "text-[12px] font-semibold tracking-wide uppercase outline-none",
            danger ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {title}
        </h2>
        <p className="text-[13px] leading-snug text-muted-foreground/85">{description}</p>
      </div>

      <div
        className={cn(
          "ios-grouped-card p-4 md:rounded-xl md:border md:bg-background md:p-6 md:shadow-none",
          danger && "md:border-destructive/40",
        )}
      >
        <div className="mb-5 hidden flex-col gap-1 md:flex">
          <h2 tabIndex={-1} className={cn("text-base font-semibold outline-none", danger && "text-destructive")}>
            {title}
          </h2>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        {children}
      </div>
    </section>
  );
}

/** A polite live region for "Saved" messages next to a form's button. */
function SaveStatus({ message }: { message: string }) {
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {message}
    </p>
  );
}

// ---------- profile ----------

function ProfileSection({ me }: { me: Me }) {
  const locale = useLocale();
  const [displayNameDraft, setDisplayNameDraft] = useState(me.displayName ?? "");
  const [usernameDraft, setUsernameDraft] = useState(me.username);
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [usernameTaken, setUsernameTaken] = useState<string | null>(null);
  const [formError, setFormError] = useState("");
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const usernameInput = useRef<HTMLInputElement>(null);

  // Follow changes made elsewhere (another device, a guest upgrade) unless they're being edited here.
  const [baseline, setBaseline] = useState({ displayName: me.displayName ?? "", username: me.username });
  if (baseline.displayName !== (me.displayName ?? "") || baseline.username !== me.username) {
    if (displayNameDraft === baseline.displayName) setDisplayNameDraft(me.displayName ?? "");
    if (usernameDraft === baseline.username) setUsernameDraft(me.username);
    setBaseline({ displayName: me.displayName ?? "", username: me.username });
  }

  const nextDisplayName = displayNameDraft.trim();
  const nextUsername = usernameDraft.trim();
  const displayNameChanged = nextDisplayName !== (me.displayName ?? "");
  const usernameChanged = !me.guest && nextUsername !== me.username;
  const usernameError = usernameTaken ?? (usernameTouched && !me.guest ? usernameProblem(nextUsername) : null);
  const displayNameError = displayNameProblem(nextDisplayName);
  const canSave = (displayNameChanged || usernameChanged) && !usernameError && !displayNameError && !saving;

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (usernameChanged && usernameProblem(nextUsername)) {
      setUsernameTouched(true);
      usernameInput.current?.focus();
      return;
    }
    if (!canSave) return;
    setSaving(true);
    setFormError("");
    setStatus("");
    try {
      await actions.updateMe({
        ...(displayNameChanged ? { displayName: nextDisplayName || null } : {}),
        ...(usernameChanged ? { username: nextUsername } : {}),
      });
      setUsernameTouched(false);
      setStatus(t("profile.saved"));
    } catch (err) {
      if (isStatus(err, 409)) {
        setUsernameTaken(t("val.usernameTaken"));
        usernameInput.current?.focus();
      } else {
        setFormError(messageOf(err, t("common.saveError")));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PhotoPicker me={me} />
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <Field name="displayName" invalid={displayNameError ? true : undefined}>
          <FieldLabel className="text-sm font-medium">{t("profile.displayName", locale)}</FieldLabel>
          <Input
            value={displayNameDraft}
            onChange={(e) => {
              setDisplayNameDraft(e.currentTarget.value);
              setStatus("");
            }}
            placeholder={me.username}
            autoComplete="nickname"
            className="h-9 text-base sm:max-w-sm sm:text-sm"
          />
          <FieldDescription className="text-xs text-muted-foreground">
            {tf("profile.displayNameHint", { username: me.username }, locale)}
          </FieldDescription>
          {displayNameError && (
            <FieldError match aria-live="polite" className="text-sm text-destructive">
              {displayNameError}
            </FieldError>
          )}
        </Field>
        <Field name="username" disabled={me.guest} invalid={usernameError ? true : undefined}>
          <FieldLabel className="text-sm font-medium">{t("profile.username", locale)}</FieldLabel>
          <div className="relative sm:max-w-sm">
            <span aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">
              @
            </span>
            <Input
              ref={usernameInput}
              value={usernameDraft}
              onChange={(e) => {
                setUsernameDraft(e.currentTarget.value);
                setUsernameTouched(true);
                setUsernameTaken(null);
                setStatus("");
              }}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={USERNAME_MAX}
              className="h-9 w-full pl-7 text-base sm:text-sm"
            />
          </div>
          <FieldDescription className="text-xs text-muted-foreground">
            {me.guest ? t("profile.usernameGuestHint", locale) : t("profile.usernameHint", locale)}
          </FieldDescription>
          {usernameError && (
            <FieldError match aria-live="polite" className="text-sm text-destructive">
              {usernameError}
            </FieldError>
          )}
        </Field>
        {formError && (
          <p role="alert" className="text-sm text-destructive">
            {formError}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={!canSave} focusableWhenDisabled>
            {t("profile.save", locale)}
          </Button>
          <SaveStatus message={status} />
        </div>
      </form>
    </div>
  );
}

/** Choose a photo (FileInput), crop it (ImageCropper), and upload a AVATAR_SIZE² WebP. */
function PhotoPicker({ me }: { me: Me }) {
  const locale = useLocale();
  const hintId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  async function remove() {
    setBusy(true);
    setError("");
    try {
      await actions.removeAvatar();
      toast.success(t("profile.photoRemoved"));
      trigger.current?.focus(); // the Remove button is gone now
    } catch (err) {
      setError(messageOf(err, t("profile.photoError")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-4">
      <UserAvatar user={me} size="xl" />
      <div className="flex min-w-0 flex-col gap-2">
        <span className="text-sm font-medium">{t("profile.photo", locale)}</span>
        <div className="flex flex-wrap gap-2">
          {/* Controlled and always empty: a chosen file goes straight to the cropper, so the same file can be picked again. */}
          <FileInput
            value={[]}
            accept={["image/*"]}
            maxSize={20 * 1024 * 1024}
            announcement={() => null}
            onValueChange={(files) => {
              const next = files[0];
              if (!next) return;
              setError("");
              setFile(next);
            }}
            onReject={(rejected) => {
              const reasons = rejected[0]?.reasons ?? [];
              setError(reasons.includes("file-type") ? t("profile.photoNotImage") : t("profile.photoTooBig"));
            }}
            className="w-auto"
          >
            <FileInputTrigger ref={trigger} aria-describedby={hintId} className={buttonVariants({ variant: "outline", size: "sm" })}>
              <CameraIcon aria-hidden="true" />
              {me.avatarVersion === null ? t("profile.addPhoto", locale) : t("profile.changePhoto", locale)}
            </FileInputTrigger>
          </FileInput>
          {me.avatarVersion !== null && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              className="text-foreground/80 hover:text-destructive"
              onClick={() => void remove()}
            >
              <Trash2Icon />
              {t("profile.removePhoto", locale)}
            </Button>
          )}
        </div>
        <p id={hintId} className="text-xs text-muted-foreground">
          {t("profile.photoHint", locale)}
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <CropDialog
        file={file}
        onClose={() => setFile(null)}
        finalFocus={() => trigger.current}
      />
    </div>
  );
}

/** Encodes the crop as a square image the server accepts: WebP (or PNG/JPEG where the browser can't write WebP), under AVATAR_MAX_BYTES. */
async function exportAvatar(file: File, crop: ImageCrop): Promise<Blob> {
  const attempts = [
    { type: "image/webp", quality: 0.9 },
    { type: "image/webp", quality: 0.75 },
    { type: "image/webp", quality: 0.55 },
    { type: "image/jpeg", quality: 0.8 },
    { type: "image/jpeg", quality: 0.6 },
  ] as const;
  let last: Blob | null = null;
  for (const { type, quality } of attempts) {
    // cropImage draws onto a canvas and encodes it; a browser that can't write `type` falls back to PNG.
    const out = await cropImage(file, crop, { type, quality, width: AVATAR_SIZE, height: AVATAR_SIZE, name: "avatar" });
    last = out;
    if (out.size <= AVATAR_MAX_BYTES && (AVATAR_TYPES as readonly string[]).includes(out.type)) return out;
  }
  return last!;
}

function CropDialog({
  file,
  onClose,
  finalFocus,
}: {
  file: File | null;
  onClose: () => void;
  finalFocus: () => HTMLElement | null;
}) {
  const locale = useLocale();
  // Keep the last file while the dialog animates closed.
  const [shown, setShown] = useState<File | null>(file);
  if (file && file !== shown) setShown(file);
  const [url, setUrl] = useState<string | null>(null);
  const [crop, setCrop] = useState<ImageCrop>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!shown) return;
    const next = URL.createObjectURL(shown);
    setUrl(next);
    setCrop(undefined);
    setError("");
    return () => URL.revokeObjectURL(next);
  }, [shown]);

  async function save() {
    if (!shown || !crop) return;
    setSaving(true);
    setError("");
    try {
      const image = await exportAvatar(shown, crop);
      await actions.uploadAvatar(image);
      toast.success(t("profile.photoUpdated"));
      onClose();
    } catch (err) {
      setError(messageOf(err, t("profile.photoError")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <ResponsiveSheet
      open={file !== null}
      dismissible={!saving}
      onOpenChange={(open) => !open && !saving && onClose()}
      onClosed={() => setShown(null)}
      title={t("cropper.title", locale)}
      description={t("cropper.desc", locale)}
      closeLabel={t("common.cancel", locale)}
      dialogClassName="max-w-sm"
      finalFocus={finalFocus}
      footer={null}
    >
      {url && (
        <ImageCropper
          key={url}
          aria-label={t("cropper.label", locale)}
          src={url}
          mode="frame"
          aspectRatio={1}
          shape="circle"
          maxZoom={4}
          crop={crop}
          onCropChange={(next) => setCrop(next)}
          className="mx-auto max-w-72"
        >
          {({ error: loadError }) => (
            <>
              <ImageCropperViewport className="rounded-lg">
                <ImageCropperImage alt={t("cropper.alt", locale)} />
                <ImageCropperSelection aria-label={t("cropper.label", locale)} />
              </ImageCropperViewport>
              {loadError ? (
                <p role="alert" className="text-sm text-destructive">
                  {t("cropper.loadError", locale)}
                </p>
              ) : (
                <div className="flex items-center gap-3">
                  <label className="flex flex-1 items-center gap-2 text-sm text-muted-foreground">
                    <span>{t("cropper.zoom", locale)}</span>
                    <ImageCropperZoom aria-label={t("cropper.zoom", locale)} className="min-w-0 flex-1 accent-primary" />
                  </label>
                  <ImageCropperRotate className={buttonVariants({ variant: "outline", size: "sm", className: "inline-flex shrink-0 flex-row items-center gap-1.5" })}>
                    <RotateCwIcon aria-hidden="true" />
                    {t("cropper.rotate", locale)}
                  </ImageCropperRotate>
                </div>
              )}
            </>
          )}
        </ImageCropper>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="outline" disabled={saving} className="hidden sm:inline-flex" onClick={onClose}>
          {t("common.cancel", locale)}
        </Button>
        <Button
          type="button"
          disabled={!crop || saving}
          focusableWhenDisabled
          pendingAnnouncement={t("common.loading", locale)}
          className="h-11 rounded-xl md:h-9 md:rounded-md"
          onClick={() => void save()}
        >
          {t("cropper.save", locale)}
        </Button>
      </div>
    </ResponsiveSheet>
  );
}

// ---------- account ----------

function AccountSection({ me, onPasswordChanged }: { me: Me; onPasswordChanged: () => void }) {
  return (
    <div className="flex flex-col gap-8">
      <EmailForm me={me} />
      <PasswordForm onChanged={onPasswordChanged} />
    </div>
  );
}

function EmailForm({ me }: { me: Me }) {
  const locale = useLocale();
  const [email, setEmail] = useState(me.email ?? "");
  const [baseline, setBaseline] = useState(me.email ?? "");
  if (baseline !== (me.email ?? "")) {
    if (email === baseline) setEmail(me.email ?? "");
    setBaseline(me.email ?? "");
  }
  const [taken, setTaken] = useState<string | null>(null);
  const [formError, setFormError] = useState("");
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const next = email.trim();
  const changed = next !== (me.email ?? "");

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed || saving) return;
    setSaving(true);
    setFormError("");
    setStatus("");
    try {
      await actions.updateMe({ email: next || null });
      setStatus(t("account.emailSaved"));
    } catch (err) {
      if (isStatus(err, 409)) {
        setTaken(t("val.emailTaken"));
        input.current?.focus();
      } else {
        setFormError(messageOf(err, t("common.saveError")));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <Field name="email" invalid={taken ? true : undefined}>
        <FieldLabel className="text-sm font-medium">{t("account.email", locale)}</FieldLabel>
        <Input
          ref={input}
          type="email"
          value={email}
          onChange={(e) => {
            setEmail(e.currentTarget.value);
            setTaken(null);
            setStatus("");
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
        {taken && (
          <FieldError match role="alert" className="text-sm text-destructive">
            {taken}
          </FieldError>
        )}
      </Field>
      {formError && (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="outline" disabled={!changed || saving} focusableWhenDisabled>
          {t("account.saveEmail", locale)}
        </Button>
        <SaveStatus message={status} />
      </div>
    </form>
  );
}

function PasswordForm({ onChanged }: { onChanged: () => void }) {
  const { user } = useStore();
  const locale = useLocale();
  const headingId = useId();
  const [temporaryNotice, setTemporaryNotice] = useState("");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [nextTouched, setNextTouched] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const [formError, setFormError] = useState("");
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const currentInput = useRef<HTMLInputElement>(null);
  const nextInput = useRef<HTMLInputElement>(null);
  const tooShort = nextTouched && next.length > 0 && next.length < PASSWORD_MIN;

  async function recoverPassword() {
    setSaving(true);
    setFormError("");
    setWrong(null);
    setStatus("");
    try {
      const result = await api<{ password: string; expiresAt: number }>("POST", "/api/me/temporary-password");
      setCurrent(result.password);
      setTemporaryNotice(locale === "es"
        ? "Contraseña temporal cargada. Elegí una nueva antes de una hora. Solo sirve una vez, en esta sesión, para cambiar tu contraseña."
        : "Temporary password filled in. Choose a new one within one hour. It works once, in this session, to change your password.");
      nextInput.current?.focus();
    } catch (err) {
      setFormError(messageOf(err, t("common.saveError")));
    } finally {
      setSaving(false);
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (!current) {
      setWrong(t("val.passwordRequired"));
      currentInput.current?.focus();
      return;
    }
    if (next.length < PASSWORD_MIN) {
      setNextTouched(true);
      nextInput.current?.focus();
      return;
    }
    setSaving(true);
    setFormError("");
    setStatus("");
    try {
      const revoked = await actions.changePassword({ currentPassword: current, newPassword: next });
      setTemporaryNotice("");
      setCurrent("");
      setNext("");
      setNextTouched(false);
      const message = revoked > 0 ? tf("account.passwordChangedOthers", { n: revoked }) : t("account.passwordChanged");
      setStatus(message);
      toast.success(message);
      onChanged();
    } catch (err) {
      if (isStatus(err, 401)) {
        setWrong(t("val.wrongPassword"));
        currentInput.current?.focus();
      } else {
        setFormError(messageOf(err, t("common.saveError")));
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate aria-labelledby={headingId} className="flex flex-col gap-4">
      <h3 id={headingId} className="text-sm font-semibold">
        {t("account.changePassword", locale)}
      </h3>
      {/* Lets password managers attach the new password to the right account. */}
      <input type="text" name="username" autoComplete="username" value={user?.username ?? ""} readOnly hidden />
      <Field name="currentPassword" invalid={wrong ? true : undefined}>
        <FieldLabel className="text-sm font-medium">{t("account.currentPassword", locale)}</FieldLabel>
        <PasswordInput
          value={current}
          onValueChange={(value) => {
            setCurrent(value);
            setWrong(null);
            setStatus("");
          }}
          autoComplete="current-password"
          className="sm:max-w-sm"
        >
          <PasswordInputControl ref={currentInput} className="h-9 text-base sm:text-sm" />
          <PasswordInputToggle aria-label={t("password.show")} />
        </PasswordInput>
        {wrong && (
          <FieldError match role="alert" className="text-sm text-destructive">
            {wrong}
          </FieldError>
        )}
      </Field>
      <div className="flex flex-col items-start gap-2">
        <Button type="button" variant="ghost" disabled={saving} onClick={recoverPassword}>
          {locale === "es" ? "Olvidé mi contraseña: generar temporal" : "Forgot password: generate temporary password"}
        </Button>
        {temporaryNotice && <p role="status" className="text-sm text-muted-foreground">{temporaryNotice}</p>}
      </div>
      <Field name="newPassword" invalid={tooShort ? true : undefined}>
        <FieldLabel className="text-sm font-medium">{t("account.newPassword", locale)}</FieldLabel>
        <PasswordInput
          value={next}
          onValueChange={(value) => {
            setNext(value);
            setStatus("");
          }}
          autoComplete="new-password"
          className="sm:max-w-sm"
        >
          <PasswordInputControl ref={nextInput} onBlur={() => next && setNextTouched(true)} className="h-9 text-base sm:text-sm" />
          <PasswordInputToggle aria-label={t("password.show")} />
        </PasswordInput>
        <FieldDescription className="text-xs text-muted-foreground">
          {tf("account.passwordHint", { min: PASSWORD_MIN }, locale)}
        </FieldDescription>
        {tooShort && (
          <FieldError match aria-live="polite" className="text-sm text-destructive">
            {tf("val.passwordMin", { min: PASSWORD_MIN }, locale)}
          </FieldError>
        )}
      </Field>
      {formError && (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="outline" disabled={saving} focusableWhenDisabled>
          {t("account.changePassword", locale)}
        </Button>
        <SaveStatus message={status} />
      </div>
    </form>
  );
}

function GuestUpgradeSection() {
  const locale = useLocale();
  const [username, setUsername] = useState("");
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [password, setPassword] = useState("");
  const [passwordTouched, setPasswordTouched] = useState(false);
  const [email, setEmail] = useState("");
  const [usernameTaken, setUsernameTaken] = useState<string | null>(null);
  const [emailTaken, setEmailTaken] = useState<string | null>(null);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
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
      // This section turns into the regular Account section; land on its heading.
      goToSection("account");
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
    <div className="flex flex-col gap-6">
      <form onSubmit={onSubmit} className="flex flex-col gap-4">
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
        <div>
          <Button type="submit" disabled={saving} focusableWhenDisabled>
            {t("guestSave.submit", locale)}
          </Button>
        </div>
      </form>
      <div className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">{t("guestSave.existing", locale)}</span>
          <span className="text-xs text-muted-foreground">{t("guestSave.existingHint", locale)}</span>
        </div>
        <ComingSoonButton label={t("auth.signIn", locale)} />
      </div>
    </div>
  );
}

function ComingSoonButton({ label, icon: Icon }: { label: string; icon?: LucideIcon }) {
  const locale = useLocale();
  return (
    <Button type="button" variant="outline" size="sm" disabled focusableWhenDisabled className="shrink-0 self-start sm:self-auto">
      {Icon && <Icon aria-hidden="true" />}
      {label}
      <Badge variant="secondary" className="ml-1">
        {t("common.comingSoon", locale)}
      </Badge>
    </Button>
  );
}

// ---------- devices ----------

function deviceLabel(ua: string | null): string {
  const { browser, os } = parseUserAgent(ua);
  if (browser && os) return tf("devices.on", { browser, os });
  return browser ?? os ?? t("devices.unknown");
}

function relativeTime(ts: number, locale: Locale): string {
  const seconds = Math.round((ts - Date.now()) / 1000);
  const fmt = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const abs = Math.abs(seconds);
  if (abs < 60) return fmt.format(0, "second");
  if (abs < 3600) return fmt.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return fmt.format(Math.round(seconds / 3600), "hour");
  if (abs < 86400 * 30) return fmt.format(Math.round(seconds / 86400), "day");
  return fmt.format(Math.round(seconds / (86400 * 30)), "month");
}

const deviceIcons = { phone: SmartphoneIcon, tablet: TabletIcon, desktop: MonitorIcon } as const;

function DevicesSection({ version }: { version: number }) {
  const locale = useLocale();
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    setError("");
    actions
      .listSessions()
      .then((list) => active && setSessions(list))
      .catch(() => active && setError(t("devices.loadError")));
    return () => {
      active = false;
    };
  }, [version, reload]);

  const others = sessions?.filter((s) => !s.current) ?? [];

  async function revoke(session: SessionInfo, button: HTMLElement) {
    // The nearest other device that can be signed out, in either direction ("This device" has no button).
    const buttons = [...(button.closest("ul")?.querySelectorAll<HTMLElement>("button[data-revoke]") ?? [])];
    const at = buttons.indexOf(button);
    const neighbor = buttons[at + 1] ?? buttons[at - 1];
    try {
      await actions.revokeSession(session.id);
      setSessions((cur) => cur?.filter((s) => s.id !== session.id) ?? null);
      toast.info(tf("devices.signedOut", { device: deviceLabel(session.userAgent) }));
      // Keep focus in the list: the next device's button, else the section heading.
      (neighbor ?? document.querySelector<HTMLElement>(`#${sectionId("devices")} h2`))?.focus();
    } catch (err) {
      setError(messageOf(err, t("devices.revokeError")));
    }
  }

  async function revokeOthers() {
    if (
      !(await confirm({
        title: t("devices.signOutOthersTitle"),
        description: t("devices.signOutOthersBody"),
        action: t("devices.signOutOthers"),
        destructive: true,
      }))
    ) {
      return;
    }
    try {
      const n = await actions.revokeOtherSessions();
      setSessions((cur) => cur?.filter((s) => s.current) ?? null);
      toast.info(tf("devices.signedOutOthers", { n }));
      document.querySelector<HTMLElement>(`#${sectionId("devices")} h2`)?.focus();
    } catch (err) {
      setError(messageOf(err, t("devices.revokeError")));
    }
  }

  if (error && !sessions) {
    return (
      <div className="flex items-center gap-3">
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={() => setReload((n) => n + 1)}>
          {t("common.retry", locale)}
        </Button>
      </div>
    );
  }
  if (!sessions) return <p className="text-sm text-muted-foreground">{t("common.loading", locale)}</p>;

  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col divide-y rounded-lg border" aria-label={t("settings.devices", locale)}>
        {sessions.map((s) => {
          const { kind } = parseUserAgent(s.userAgent);
          const Icon = deviceIcons[kind];
          const label = deviceLabel(s.userAgent);
          const signedIn = new Date(s.createdAt).toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" });
          return (
            <li key={s.id} className="flex items-center gap-3 px-3 py-2.5">
              <Icon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium">
                  <span className="truncate">{label}</span>
                  {s.current && <Badge variant="secondary">{t("devices.thisDevice", locale)}</Badge>}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {s.current ? null : `${tf("devices.lastActive", { when: relativeTime(s.lastUsedAt, locale) }, locale)} · `}
                  {tf("devices.signedIn", { date: signedIn }, locale)}
                </span>
              </div>
              {!s.current && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-revoke
                  aria-label={tf("devices.signOutLabel", { device: label }, locale)}
                  className="shrink-0 text-muted-foreground hover:text-destructive"
                  onClick={(event) => void revoke(s, event.currentTarget)}
                >
                  {t("devices.signOut", locale)}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {others.length > 0 ? (
        <div>
          <Button type="button" variant="outline" size="sm" onClick={() => void revokeOthers()}>
            {t("devices.signOutOthers", locale)}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("devices.onlyThis", locale)}</p>
      )}
    </div>
  );
}

// ---------- notifications ----------

function NotificationsSection() {
  const locale = useLocale();
  const descriptionId = useId();
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void getPushStatus().then((s) => active && setStatus(s));
    return () => {
      active = false;
    };
  }, []);

  async function toggle(on: boolean) {
    setBusy(true);
    try {
      if (on) {
        const result = await ensurePushSubscription();
        const next: PushStatus =
          result === "subscribed" ? "on" : result === "notifications-only" ? "local-only" : result === "denied" ? "denied" : "unsupported";
        setStatus(next);
        if (next === "on" || next === "local-only") toast.success(t("notifications.enabled"));
      } else {
        await disablePushSubscription();
        setStatus("off");
        toast.info(t("notifications.disabled"));
      }
    } catch {
      toast.error(t("notifications.error"));
    } finally {
      setBusy(false);
    }
  }

  const note =
    status === "unsupported"
      ? t("notifications.unsupported", locale)
      : status === "denied"
        ? t("notifications.denied", locale)
        : status === "local-only"
          ? t("notifications.localOnly", locale)
          : null;

  return (
    <div className="flex flex-col gap-3">
      <label className="flex items-center justify-between gap-4 rounded-lg border px-3 py-3">
        <span className="text-sm font-medium">{t("notifications.push", locale)}</span>
        <Switch
          checked={status === "on" || status === "local-only"}
          disabled={status === null || status === "unsupported" || status === "local-only" || busy}
          aria-describedby={descriptionId}
          onCheckedChange={(checked) => void toggle(checked)}
        >
          <SwitchThumb />
        </Switch>
      </label>
      <div id={descriptionId} className="flex flex-col gap-1.5 text-xs text-muted-foreground">
        {note && (
          <p role={status === "denied" ? "alert" : undefined} className={cn(status === "denied" && "text-destructive")}>
            {note}
          </p>
        )}
        <p>{t("notifications.pushHint", locale)}</p>
      </div>
    </div>
  );
}

// ---------- preferences ----------

const themes: { value: Theme; key: I18nKey; icon: LucideIcon }[] = [
  { value: "system", key: "theme.system", icon: MonitorIcon },
  { value: "light", key: "theme.light", icon: SunIcon },
  { value: "dark", key: "theme.dark", icon: MoonIcon },
];
const densities: { value: Density; key: I18nKey }[] = [
  { value: "comfortable", key: "density.comfortable" },
  { value: "compact", key: "density.compact" },
];
const languages: { value: Locale; label: string }[] = [
  { value: "en", label: "English" },
  { value: "es", label: "Español" },
];
const startViews: { value: StartView; key: I18nKey }[] = [
  { value: "last", key: "start.last" },
  { value: "today", key: "nav.today" },
  { value: "upcoming", key: "nav.upcoming" },
  { value: "assigned", key: "nav.assigned" },
];
const completedOptions: { value: CompletedMode; key: I18nKey }[] = [
  { value: "section", key: "completed.sectionShort" },
  { value: "inline", key: "completed.inlineShort" },
  { value: "hide", key: "completed.hideShort" },
];

function PreferencesSection() {
  const { theme, density, user } = useStore();
  const locale = useLocale();
  const defaultCompleted = user?.defaultCompleted ?? DEFAULT_COMPLETED_MODE;
  return (
    <div className="flex flex-col gap-5">
      <PreferenceRow label={t("account.theme", locale)}>
        <SegmentedControl value={theme} onValueChange={(v) => v && actions.setTheme(v as Theme)}>
          <SegmentedControlIndicator />
          {themes.map(({ value, key, icon: Icon }) => (
            <SegmentedControlItem key={value} value={value} className="gap-1.5">
              <Icon aria-hidden="true" className="size-3.5" />
              {t(key, locale)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </PreferenceRow>
      <PreferenceRow label={t("account.density", locale)}>
        <SegmentedControl value={density} onValueChange={(v) => v && actions.setDensity(v as Density)}>
          <SegmentedControlIndicator />
          {densities.map(({ value, key }) => (
            <SegmentedControlItem key={value} value={value}>
              {t(key, locale)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </PreferenceRow>
      <PreferenceRow label={t("account.language", locale)}>
        <SegmentedControl value={locale} onValueChange={(v) => v && setLocale(v as Locale)}>
          <SegmentedControlIndicator />
          {languages.map(({ value, label }) => (
            <SegmentedControlItem key={value} value={value} lang={value}>
              {label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </PreferenceRow>
      <PreferenceRow label={t("prefs.startView", locale)} hint={t("prefs.startViewHint", locale)}>
        <Select
          items={startViews.map(({ value, key }) => ({ value, label: t(key, locale) }))}
          value={user?.startView ?? "last"}
          onValueChange={(v) => v && void actions.setStartView(v as StartView)}
        >
          <SelectTrigger className={buttonVariants({ variant: "outline", className: "h-9 w-full justify-between font-normal sm:w-48" })}>
            <SelectValue />
            <ChevronDownIcon aria-hidden="true" className="text-muted-foreground" />
          </SelectTrigger>
          <SelectContent collisionPadding={8}>
            {startViews.map(({ value, key }) => (
              <SelectItem key={value} value={value}>
                {t(key, locale)}
                <SelectItemIndicator className="ml-auto">
                  <CheckIcon aria-hidden="true" className="size-4" />
                </SelectItemIndicator>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </PreferenceRow>
      <PreferenceRow label={t("list.completedTasks", locale)} hint={t("prefs.completedHint", locale)}>
        <SegmentedControl
          value={defaultCompleted}
          onValueChange={(v) => v && void actions.setDefaultCompleted(v as CompletedMode)}
        >
          <SegmentedControlIndicator />
          {completedOptions.map(({ value, key }) => (
            <SegmentedControlItem key={value} value={value}>
              {t(key, locale)}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </PreferenceRow>
    </div>
  );
}

function PreferenceRow({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <Field className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-col gap-0.5">
        <FieldLabel className="text-sm font-medium">{label}</FieldLabel>
        {hint && <FieldDescription className="text-xs text-muted-foreground">{hint}</FieldDescription>}
      </div>
      {children}
    </Field>
  );
}

// ---------- help ----------

function HelpSection() {
  const locale = useLocale();
  const { buildId, available, checking, applying } = usePwaUpdate();

  async function onCheckUpdates() {
    const result = await checkForPwaUpdate({ force: true });
    if (result === "up-to-date") toast.info(t("update.upToDate", locale));
    else if (result === "error") toast.error(t("update.checkError", locale));
  }

  return (
    <ul className="flex flex-col divide-y rounded-lg border">
      <li className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">{t("account.shortcuts", locale)}</span>
          <span className="text-xs text-muted-foreground">{t("help.shortcutsHint", locale)}</span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => actions.setShortcutsOpen(true)}
          className="shrink-0 self-start sm:self-auto"
        >
          <KeyboardIcon aria-hidden="true" />
          {t("help.viewShortcuts", locale)}
          <kbd className="ml-1 rounded border bg-muted px-1 py-0.5 font-mono text-[0.625rem] text-muted-foreground">?</kbd>
        </Button>
      </li>
      <li className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">{t("update.versionLabel", locale)}</span>
          <span className="text-xs text-muted-foreground">{tf("update.versionHint", { id: buildId }, locale)}</span>
        </div>
        {available ? (
          <Button
            type="button"
            size="sm"
            disabled={applying}
            onClick={() => void applyPwaUpdate()}
            className="shrink-0 self-start sm:self-auto"
          >
            <RefreshCwIcon aria-hidden="true" className={applying ? "animate-spin" : undefined} />
            {applying ? t("update.updating", locale) : t("update.now", locale)}
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={checking}
            onClick={() => void onCheckUpdates()}
            className="shrink-0 self-start sm:self-auto"
          >
            <RefreshCwIcon aria-hidden="true" className={checking ? "animate-spin" : undefined} />
            {checking ? t("update.checking", locale) : t("update.check", locale)}
          </Button>
        )}
      </li>
    </ul>
  );
}

// ---------- danger zone (Phase 2) ----------

function DangerSection() {
  const locale = useLocale();
  const [deleteOpen, setDeleteOpen] = useState(false);
  return (
    <>
      <ul className="flex flex-col divide-y rounded-lg border">
        <li className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">{t("danger.export", locale)}</span>
            <span className="text-xs text-muted-foreground">{t("danger.exportHint", locale)}</span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0 self-start sm:self-auto"
            pendingAnnouncement={t("danger.exporting", locale)}
            onClick={downloadExport}
          >
            <DownloadIcon aria-hidden="true" />
            {t("danger.export", locale)}
          </Button>
        </li>
        <li className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">{t("danger.delete", locale)}</span>
            <span className="text-xs text-muted-foreground">{t("danger.deleteHint", locale)}</span>
          </div>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="shrink-0 self-start sm:self-auto"
            onClick={() => setDeleteOpen(true)}
          >
            <Trash2Icon aria-hidden="true" />
            {t("danger.delete", locale)}
          </Button>
        </li>
      </ul>
      <DeleteAccountDialog open={deleteOpen} onOpenChange={setDeleteOpen} />
    </>
  );
}

/** Fetches GET /api/me/export and saves it under the server's Content-Disposition filename. */
async function downloadExport(): Promise<void> {
  try {
    const res = await fetch("/api/me/export", { credentials: "same-origin" });
    if (!res.ok) throw new Error(`Export failed (${res.status})`);
    const blob = await res.blob();
    const disposition = res.headers.get("Content-Disposition") ?? "";
    const name = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition)?.[1];
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    // The server dates the file in UTC; name it with the local date the person sees.
    const now = new Date();
    const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    link.download = name ? decodeURIComponent(name).replace(/\d{4}-\d{2}-\d{2}/, localDate) : `a1-todo-export-${localDate}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch {
    toast.error(t("danger.exportError"));
  }
}
