import { useState } from "react";
import {
  ArrowUpRightIcon,
  CheckIcon,
  CircleAlertIcon,
  ClockIcon,
  KeyboardIcon,
  LanguagesIcon,
  LaptopIcon,
  Link2Icon,
  LockIcon,
  NotebookTextIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  SparklesIcon,
  TabletIcon,
  UserRoundIcon,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { authErrorMessage } from "@/lib/account-errors";
import { APP_ICON_URL } from "@/lib/env";
import { setLocale, t, useLocale, type I18nKey } from "@/lib/i18n";
import { goToSignedOut } from "@/lib/signed-out-nav";
import { actions } from "@/lib/store";
import { cn } from "@/lib/utils";

const REPO_URL = "https://github.com/agustindiazg/a1";
const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;
const CONTACT_EMAIL = "hello@cientocincostudio.com";

/** The public home page for signed-out visitors at "/". Signed-in users never see it. */
export function LandingPage() {
  return (
    <div className="landing h-full overflow-y-auto overscroll-y-contain bg-[var(--app-canvas)] text-foreground [-webkit-overflow-scrolling:touch]">
      <LandingHeader />
      <main>
        <Hero />
        <Features />
        <Agents />
        <OpenSource />
        <ClosingCta />
      </main>
      <LandingFooter />
    </div>
  );
}

function LandingHeader() {
  const locale = useLocale();
  const other = locale === "es" ? "en" : "es";
  return (
    <header className="sticky top-0 z-10 border-b border-[var(--app-pane-border)] bg-[var(--app-canvas)]/85 pt-[env(safe-area-inset-top)] backdrop-blur">
      <nav aria-label={t("landing.nav", locale)} className="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4 sm:px-6">
        <a href="/" className="mr-auto flex items-center gap-2 font-semibold tracking-tight no-underline">
          <img src={APP_ICON_URL} alt="" className="size-7" />
          A1 Todo
        </a>
        <Button variant="ghost" size="sm" aria-label={t("landing.switchLanguageLabel", locale)} onClick={() => setLocale(other)}>
          <LanguagesIcon aria-hidden="true" />
          <span className="hidden sm:inline">{t("landing.switchLanguage", locale)}</span>
        </Button>
        <a href={REPO_URL} className={buttonVariants({ variant: "ghost", size: "sm", className: "hidden items-center justify-center gap-2 whitespace-nowrap no-underline sm:inline-flex" })}>
          GitHub
        </a>
        <Button variant="outline" size="sm" onClick={() => goToSignedOut("/login")}>
          {t("landing.signIn", locale)}
        </Button>
      </nav>
    </header>
  );
}

/** The guest button: one click creates a guest account and opens the app. */
function GuestButton({ className }: { className?: string }) {
  const locale = useLocale();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function onGuest() {
    setPending(true);
    setError("");
    try {
      await actions.signInAsGuest();
    } catch (err) {
      setError(authErrorMessage(err));
      setPending(false);
    }
  }

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <Button
        size="lg"
        className="h-11 rounded-xl px-6 text-[0.9375rem]"
        pendingAnnouncement={t("landing.tryGuestPending", locale)}
        disabled={pending}
        focusableWhenDisabled
        onClick={() => void onGuest()}
      >
        <UserRoundIcon />
        {t("landing.tryGuest", locale)}
      </Button>
      {error && (
        <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
          <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}

function Hero() {
  const locale = useLocale();
  return (
    <section className="mx-auto grid max-w-6xl items-center gap-12 px-4 pt-14 pb-16 sm:px-6 md:pt-20 lg:grid-cols-[1.1fr_1fr]">
      <div className="flex flex-col items-start gap-6">
        <Badge variant="outline" className="rounded-full px-3 py-1 text-[0.8125rem]">
          {t("landing.badge", locale)}
        </Badge>
        <h1 className="text-4xl leading-[1.1] font-semibold tracking-tight text-balance sm:text-5xl">{t("landing.title", locale)}</h1>
        <p className="max-w-xl text-lg text-pretty text-muted-foreground">{t("landing.subtitle", locale)}</p>
        <div className="flex flex-wrap items-start gap-3">
          <GuestButton />
          <a href={REPO_URL} className={buttonVariants({ variant: "outline", size: "lg", className: "h-11 rounded-xl inline-flex items-center justify-center gap-2 whitespace-nowrap no-underline" })}>
            {t("landing.github", locale)}
            <ArrowUpRightIcon aria-hidden="true" />
          </a>
        </div>
        <p className="text-sm text-muted-foreground">
          {t("landing.guestNote", locale)} {t("landing.haveAccount", locale)}{" "}
          <button type="button" className="font-medium text-foreground underline underline-offset-4" onClick={() => goToSignedOut("/login")}>
            {t("landing.signIn", locale)}
          </button>
        </p>
      </div>
      <DemoProject />
    </section>
  );
}

const DEMO_TASKS: { label: I18nKey; done: boolean; who: string; due?: boolean; agent?: boolean }[] = [
  { label: "landing.demo.task1", done: true, who: "M" },
  { label: "landing.demo.task2", done: false, who: "A", due: true },
  { label: "landing.demo.task3", done: false, who: "C", agent: true },
  { label: "landing.demo.task4", done: false, who: "L" },
];

/** A static picture of a shared project, drawn with the app's own look. */
function DemoProject() {
  const locale = useLocale();
  return (
    <figure aria-label={t("landing.demo.label", locale)} className="rounded-2xl border border-[var(--app-pane-border)] bg-[var(--app-surface)] p-5 shadow-[0_8px_30px_rgba(0,0,0,0.06)]">
      <div className="mb-4 flex items-center gap-3">
        <span aria-hidden="true" className="flex size-8 items-center justify-center rounded-lg bg-[var(--project-orange)] text-base">🚀</span>
        <div className="mr-auto">
          <p className="font-semibold">{t("landing.demo.project", locale)}</p>
          <p className="text-xs text-muted-foreground">{t("landing.demo.members", locale)}</p>
        </div>
        <span className="flex items-center gap-1.5 text-xs font-medium text-[var(--success)]">
          <span aria-hidden="true" className="size-2 animate-pulse rounded-full bg-[var(--success)] motion-reduce:animate-none" />
          {t("landing.demo.live", locale)}
        </span>
      </div>
      <ul className="flex flex-col divide-y divide-[var(--app-separator)]">
        {DEMO_TASKS.map((task) => (
          <DemoTask key={task.label} {...task} />
        ))}
      </ul>
    </figure>
  );
}

function DemoTask({ label, done, who, due, agent }: (typeof DEMO_TASKS)[number]) {
  const locale = useLocale();
  return (
    <li className="flex items-start gap-3 py-3">
      <span
        aria-hidden="true"
        className={cn(
          "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border",
          done ? "border-[var(--app-tint)] bg-[var(--app-tint)] text-white" : "border-[var(--ui-input)]",
        )}
      >
        {done && <CheckIcon className="size-3.5" strokeWidth={3} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn("block text-sm", done && "text-muted-foreground line-through")}>{t(label, locale)}</span>
        {agent && (
          <span className="mt-1 inline-flex items-center gap-1 text-xs text-[var(--app-accent-foreground)]">
            <SparklesIcon aria-hidden="true" className="size-3" />
            {t("landing.demo.agent", locale)}
          </span>
        )}
      </span>
      {due && <span className="text-xs font-medium text-[var(--project-red)]">{t("landing.demo.due", locale)}</span>}
      <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-[0.6875rem] font-semibold text-muted-foreground">
        {who}
      </span>
    </li>
  );
}

const FEATURES: { icon: LucideIcon; title: I18nKey; body: I18nKey }[] = [
  { icon: SmartphoneIcon, title: "landing.features.live", body: "landing.features.liveBody" },
  { icon: RefreshCwIcon, title: "landing.features.offline", body: "landing.features.offlineBody" },
  { icon: Link2Icon, title: "landing.features.share", body: "landing.features.shareBody" },
  { icon: NotebookTextIcon, title: "landing.features.notes", body: "landing.features.notesBody" },
  { icon: SparklesIcon, title: "landing.features.capture", body: "landing.features.captureBody" },
  { icon: KeyboardIcon, title: "landing.features.keyboard", body: "landing.features.keyboardBody" },
];

function Features() {
  const locale = useLocale();
  return (
    <section className="border-y border-[var(--app-pane-border)] bg-[var(--app-surface)]">
      <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
        <h2 className="max-w-2xl text-2xl font-semibold tracking-tight text-balance sm:text-3xl">{t("landing.features.title", locale)}</h2>
        <ul className="mt-10 grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((feature) => (
            <Point key={feature.title} {...feature} />
          ))}
        </ul>
      </div>
    </section>
  );
}

function Point({ icon: Icon, title, body }: { icon: LucideIcon; title: I18nKey; body: I18nKey }) {
  const locale = useLocale();
  return (
    <li className="flex flex-col gap-2">
      <span aria-hidden="true" className="flex size-9 items-center justify-center rounded-xl bg-[var(--app-accent-soft)] text-[var(--app-accent-foreground)]">
        <Icon className="size-[1.125rem]" />
      </span>
      <h3 className="font-semibold">{t(title, locale)}</h3>
      <p className="text-sm text-pretty text-muted-foreground">{t(body, locale)}</p>
    </li>
  );
}

const AGENT_POINTS: { icon: LucideIcon; title: I18nKey; body: I18nKey }[] = [
  { icon: ShieldCheckIcon, title: "landing.agents.readonly", body: "landing.agents.readonlyBody" },
  { icon: LockIcon, title: "landing.agents.projects", body: "landing.agents.projectsBody" },
  { icon: ClockIcon, title: "landing.agents.expire", body: "landing.agents.expireBody" },
];

function Agents() {
  const locale = useLocale();
  return (
    <section className="mx-auto grid max-w-6xl items-center gap-12 px-4 py-20 sm:px-6 lg:grid-cols-2">
      <div className="flex flex-col gap-5">
        <p className="text-sm font-semibold text-[var(--app-accent-foreground)]">{t("landing.agents.eyebrow", locale)}</p>
        <h2 className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl">{t("landing.agents.title", locale)}</h2>
        <p className="text-pretty text-muted-foreground">{t("landing.agents.body", locale)}</p>
        <ul className="mt-2 flex flex-col gap-6">
          {AGENT_POINTS.map((point) => (
            <Point key={point.title} {...point} />
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">{t("landing.agents.clients", locale)}</p>
      </div>
      <AgentChat />
    </section>
  );
}

/** A static picture of an assistant working in A1 over MCP. */
function AgentChat() {
  const locale = useLocale();
  return (
    <figure aria-label={t("landing.agents.chatLabel", locale)} className="flex flex-col gap-3 rounded-2xl border border-[var(--app-pane-border)] bg-[var(--app-surface)] p-5 shadow-[0_8px_30px_rgba(0,0,0,0.06)]">
      <p className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-[var(--app-tint)] px-4 py-2.5 text-sm text-[var(--app-tint-foreground)]">
        {t("landing.agents.prompt", locale)}
      </p>
      <div className="mr-auto flex max-w-[90%] flex-col gap-2 rounded-2xl rounded-bl-md bg-muted px-4 py-3 text-sm">
        <code className="w-fit rounded-md bg-[var(--app-surface)] px-2 py-1 font-mono text-xs text-muted-foreground">a1 · add_tasks</code>
        <p>{t("landing.agents.reply", locale)}</p>
      </div>
    </figure>
  );
}

function OpenSource() {
  const locale = useLocale();
  return (
    <section className="border-y border-[var(--app-pane-border)] bg-[var(--app-surface)]">
      <div className="mx-auto grid max-w-6xl gap-12 px-4 py-16 sm:px-6 md:grid-cols-2">
        <div className="flex flex-col items-start gap-4">
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">{t("landing.oss.title", locale)}</h2>
          <p className="text-pretty text-muted-foreground">{t("landing.oss.body", locale)}</p>
          <a href={REPO_URL} className={buttonVariants({ variant: "outline", size: "lg", className: "rounded-xl inline-flex items-center justify-center gap-2 whitespace-nowrap no-underline" })}>
            {t("landing.oss.star", locale)}
            <ArrowUpRightIcon aria-hidden="true" />
          </a>
          <p className="text-sm text-muted-foreground">{t("landing.oss.story", locale)}</p>
        </div>
        <div className="flex flex-col items-start gap-4">
          <div aria-hidden="true" className="flex gap-2 text-muted-foreground">
            <LaptopIcon className="size-6" />
            <SmartphoneIcon className="size-6" />
            <TabletIcon className="size-6" />
          </div>
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">{t("landing.apps.title", locale)}</h2>
          <p className="text-pretty text-muted-foreground">{t("landing.apps.body", locale)}</p>
          <Badge variant="outline" className="rounded-full px-3 py-1 text-[0.8125rem]">
            {t("landing.apps.soon", locale)}
          </Badge>
        </div>
      </div>
    </section>
  );
}

function ClosingCta() {
  const locale = useLocale();
  return (
    <section className="mx-auto flex max-w-2xl flex-col items-center gap-5 px-4 py-20 text-center sm:px-6">
      <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">{t("landing.cta.title", locale)}</h2>
      <p className="text-pretty text-muted-foreground">{t("landing.cta.body", locale)}</p>
      <GuestButton className="items-center" />
    </section>
  );
}

function LandingFooter() {
  const locale = useLocale();
  return (
    <footer className="border-t border-[var(--app-pane-border)] pb-[env(safe-area-inset-bottom)]">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-8 text-sm text-muted-foreground sm:px-6">
        <span className="mr-auto">A1 Todo</span>
        <a href={REPO_URL} className="no-underline hover:text-foreground">GitHub</a>
        <a href={LICENSE_URL} className="no-underline hover:text-foreground">{t("landing.footer.license", locale)}</a>
        <a href={`mailto:${CONTACT_EMAIL}`} className="no-underline hover:text-foreground">{t("landing.footer.contact", locale)}</a>
      </div>
    </footer>
  );
}
