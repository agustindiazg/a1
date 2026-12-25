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
import "@fontsource-variable/nunito/wght.css";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { authErrorMessage } from "@/lib/account-errors";
import { setLocale, t, useLocale, type I18nKey } from "@/lib/i18n";
import { goToSignedOut } from "@/lib/signed-out-nav";
import { actions } from "@/lib/store";
import { cn } from "@/lib/utils";
import { LandingMascot } from "./LandingMascot";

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
    <header className="sticky top-0 z-20 bg-[#24104f]/85 pt-[env(safe-area-inset-top)] text-white backdrop-blur">
      <nav aria-label={t("landing.nav", locale)} className="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4 sm:px-6">
        <a href="/" className="landing-display mr-auto flex items-center gap-2 text-lg font-black tracking-tight text-white no-underline">
          <LandingMascot id="nav" className="size-8 drop-shadow-none" />
          A1 Todo
        </a>
        <Button variant="ghost" size="sm" className="text-white hover:bg-white/10" aria-label={t("landing.switchLanguageLabel", locale)} onClick={() => setLocale(other)}>
          <LanguagesIcon aria-hidden="true" />
          <span className="hidden sm:inline">{t("landing.switchLanguage", locale)}</span>
        </Button>
        <a href={REPO_URL} className={buttonVariants({ variant: "ghost", size: "sm", className: "hidden items-center justify-center gap-2 whitespace-nowrap text-white no-underline hover:bg-white/10 sm:inline-flex" })}>
          GitHub
        </a>
        <Button variant="outline" size="sm" className="rounded-full border-white bg-white font-semibold text-[#2a1060] shadow-none hover:bg-white/90" onClick={() => goToSignedOut("/login")}>
          {t("landing.signIn", locale)}
        </Button>
      </nav>
    </header>
  );
}

/** The guest button: one click creates a guest account and opens the app. */
function GuestButton({ className, buttonClassName }: { className?: string; buttonClassName?: string }) {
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
        className={cn("h-11 rounded-xl px-6 text-[0.9375rem]", buttonClassName)}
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

const PILL_BUTTON = "landing-display h-12 rounded-full px-7 text-base font-extrabold";
const CORAL_BUTTON = `${PILL_BUTTON} border-[#ff8a7a] bg-[#ff8a7a] text-[#2a1060] shadow-[0_5px_0_#c2456b] hover:bg-[#ff9d90]`;

function Hero() {
  const locale = useLocale();
  return (
    <section className="relative overflow-hidden bg-[#3b1fa8] text-white">
      <HeroGlow />
      <div className="relative mx-auto grid max-w-6xl items-center gap-16 px-4 pt-14 pb-32 sm:px-6 md:pt-20 lg:grid-cols-[1.15fr_1fr]">
        <div className="flex flex-col items-start gap-6">
          <span className="rounded-full bg-white/15 px-3 py-1 text-[0.8125rem] font-semibold ring-1 ring-white/25">{t("landing.badge", locale)}</span>
          <h1 className="landing-display text-5xl leading-[1.02] font-black tracking-tight text-balance sm:text-6xl lg:text-7xl">{t("landing.title", locale)}</h1>
          <p className="max-w-xl text-lg text-pretty text-white/85">{t("landing.subtitle", locale)}</p>
          <div className="flex flex-wrap items-start gap-3">
            <GuestButton buttonClassName={CORAL_BUTTON} />
            <a href={REPO_URL} className={buttonVariants({ variant: "outline", size: "lg", className: `${PILL_BUTTON} inline-flex items-center justify-center gap-2 whitespace-nowrap border-white/30 bg-white/10 text-white no-underline shadow-none hover:bg-white/20` })}>
              {t("landing.github", locale)}
              <ArrowUpRightIcon aria-hidden="true" />
            </a>
          </div>
          <p className="text-sm text-white/75">
            {t("landing.guestNote", locale)} {t("landing.haveAccount", locale)}{" "}
            <button type="button" className="font-semibold text-white underline underline-offset-4" onClick={() => goToSignedOut("/login")}>
              {t("landing.signIn", locale)}
            </button>
          </p>
        </div>
        <div className="relative mt-16 lg:mt-6">
          <LandingMascot id="hero" className="absolute -top-20 right-20 z-10 size-24 rotate-6 sm:right-28" />
          <div className="rotate-2 text-foreground">
            <DemoProject />
          </div>
        </div>
      </div>
      <svg aria-hidden="true" viewBox="0 0 1440 80" preserveAspectRatio="none" className="absolute inset-x-0 bottom-0 h-14 w-full fill-[var(--app-surface)] sm:h-20">
        <path d="M0 44 C 320 92 640 4 980 30 C 1180 46 1330 64 1440 52 L1440 80 L0 80 Z" />
      </svg>
    </section>
  );
}

/** Soft colour blobs behind the hero. */
function HeroGlow() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
      <div className="absolute -top-32 -left-24 size-[30rem] rounded-full bg-[#c86bfa] opacity-60 blur-3xl" />
      <div className="absolute top-8 -right-24 size-[26rem] rounded-full bg-[#ff7a9a] opacity-50 blur-3xl" />
      <div className="absolute -bottom-40 left-1/3 size-[32rem] rounded-full bg-[#5b8cff] opacity-50 blur-3xl" />
    </div>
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
    <section className="border-b border-[var(--app-pane-border)] bg-[var(--app-surface)]">
      <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
        <h2 className="landing-display max-w-2xl text-3xl font-black tracking-tight text-balance sm:text-4xl">{t("landing.features.title", locale)}</h2>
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
    <section className="px-4 py-20 sm:px-6">
      <div className="relative mx-auto grid max-w-6xl items-center gap-12 overflow-hidden rounded-[2rem] bg-[#1d0f45] px-6 py-12 text-white sm:px-10 sm:py-14 lg:grid-cols-2">
        <div aria-hidden="true" className="pointer-events-none absolute -right-24 -bottom-28 size-96 rounded-full bg-[#c86bfa] opacity-40 blur-3xl" />
        <div className="relative flex flex-col gap-5">
          <p className="text-sm font-bold text-[#ffb3a8]">{t("landing.agents.eyebrow", locale)}</p>
          <h2 className="landing-display text-3xl leading-tight font-black tracking-tight text-balance sm:text-4xl">{t("landing.agents.title", locale)}</h2>
          <p className="text-pretty text-white/75">{t("landing.agents.body", locale)}</p>
          <ul className="mt-2 flex flex-col gap-5">
            {AGENT_POINTS.map((point) => (
              <AgentPoint key={point.title} {...point} />
            ))}
          </ul>
          <ClientChips />
        </div>
        <div className="relative pt-8 text-foreground lg:pt-0">
          <LandingMascot id="agents" className="absolute -top-6 -right-2 z-10 size-20 rotate-12 lg:-top-12" />
          <AgentChat />
        </div>
      </div>
    </section>
  );
}

function AgentPoint({ icon: Icon, title, body }: { icon: LucideIcon; title: I18nKey; body: I18nKey }) {
  const locale = useLocale();
  return (
    <li className="flex gap-3">
      <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-[#ffb3a8]">
        <Icon className="size-[1.125rem]" />
      </span>
      <div>
        <h3 className="font-bold">{t(title, locale)}</h3>
        <p className="text-sm text-pretty text-white/70">{t(body, locale)}</p>
      </div>
    </li>
  );
}

const CLIENT_CHIPS = [
  { name: "Claude", tone: "bg-[#ff8a7a] text-[#2a1060]" },
  { name: "Claude Code", tone: "bg-[#ffe27a] text-[#2a1060]" },
  { name: "ChatGPT", tone: "bg-[#8b7bff] text-white" },
  { name: "Codex", tone: "bg-[#5ee0b4] text-[#10342a]" },
  { name: "Cursor", tone: "bg-[#c86bfa] text-white" },
];

function ClientChips() {
  const locale = useLocale();
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-white/60">{t("landing.agents.clients", locale)}</p>
      <ul className="flex flex-wrap gap-2">
        {CLIENT_CHIPS.map((chip) => (
          <li key={chip.name} className={cn("landing-display rounded-full px-3 py-1 text-sm font-extrabold", chip.tone)}>
            {chip.name}
          </li>
        ))}
      </ul>
    </div>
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
        <span className="mr-auto">A1 Todo · {t("landing.footer.made", locale)}</span>
        <a href={REPO_URL} className="no-underline hover:text-foreground">GitHub</a>
        <a href={LICENSE_URL} className="no-underline hover:text-foreground">{t("landing.footer.license", locale)}</a>
        <a href={`mailto:${CONTACT_EMAIL}`} className="no-underline hover:text-foreground">{t("landing.footer.contact", locale)}</a>
      </div>
    </footer>
  );
}
