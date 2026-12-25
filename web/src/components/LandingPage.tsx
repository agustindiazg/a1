import "@fontsource-variable/nunito/wght.css";
import { ArrowUpRightIcon, CheckIcon, LanguagesIcon, RefreshCwIcon, SparklesIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { setLocale, t, useLocale, type I18nKey } from "@/lib/i18n";
import { goToSignedOut } from "@/lib/signed-out-nav";
import { cn } from "@/lib/utils";
import { GuestButton, LANDING_REPO_URL, PILL_BUTTON } from "./LandingGuestButton";
import { LandingMascot } from "./LandingMascot";
import { Agents, ClosingCta, Features, OpenSource, Steps } from "./LandingSections";

const LICENSE_URL = `${LANDING_REPO_URL}/blob/main/LICENSE`;
const CONTACT_EMAIL = "hello@cientocincostudio.com";

/** The public home page for signed-out visitors at "/". Signed-in users never see it. */
export function LandingPage() {
  return (
    <div className="landing h-full overflow-y-auto overscroll-y-contain bg-[#fbf7ff] text-[#2a1060] [-webkit-overflow-scrolling:touch]">
      <LandingHeader />
      <main>
        <Hero />
        <Steps />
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
        <a href={LANDING_REPO_URL} className={buttonVariants({ variant: "ghost", size: "sm", className: "hidden items-center justify-center gap-2 whitespace-nowrap text-white no-underline hover:bg-white/10 sm:inline-flex" })}>
          GitHub
        </a>
        <Button variant="outline" size="sm" className="rounded-full border-white bg-white font-semibold text-[#2a1060] shadow-none hover:bg-white/90" onClick={() => goToSignedOut("/login")}>
          {t("landing.signIn", locale)}
        </Button>
      </nav>
    </header>
  );
}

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
            <GuestButton />
            <a href={LANDING_REPO_URL} className={buttonVariants({ variant: "outline", size: "lg", className: `${PILL_BUTTON} inline-flex items-center justify-center gap-2 whitespace-nowrap border-white/30 bg-white/10 text-white no-underline shadow-none hover:bg-white/20` })}>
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
          <div className="rotate-2">
            <DemoProject />
          </div>
          <span className="landing-display absolute -bottom-5 -left-3 flex -rotate-3 items-center gap-1.5 rounded-full bg-[#ffe27a] px-3 py-1.5 text-sm font-extrabold text-[#2a1060] shadow-[0_4px_0_#c9a93a]">
            <RefreshCwIcon aria-hidden="true" className="size-3.5" />
            {t("landing.demo.sticker", locale)}
          </span>
        </div>
      </div>
      <svg aria-hidden="true" viewBox="0 0 1440 80" preserveAspectRatio="none" className="absolute inset-x-0 bottom-0 h-14 w-full fill-[#fbf7ff] sm:h-20">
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

const DEMO_TASKS: { label: I18nKey; done: boolean; who: string; tone: string; due?: boolean; agent?: boolean }[] = [
  { label: "landing.demo.task1", done: true, who: "M", tone: "bg-[#ffd3cc]" },
  { label: "landing.demo.task2", done: false, who: "A", tone: "bg-[#fff1b8]", due: true },
  { label: "landing.demo.task3", done: false, who: "C", tone: "bg-[#e5dcff]", agent: true },
  { label: "landing.demo.task4", done: false, who: "L", tone: "bg-[#c9f5e6]" },
];

/** A static picture of a shared project, in the landing's colours. */
function DemoProject() {
  const locale = useLocale();
  return (
    <figure aria-label={t("landing.demo.label", locale)} className="rounded-3xl bg-white p-5 text-[#2a1060] shadow-[0_24px_60px_rgba(20,0,60,0.35)]">
      <div className="mb-3 flex items-center gap-3">
        <span aria-hidden="true" className="flex size-9 items-center justify-center rounded-xl bg-[#ff8a7a] text-base">🚀</span>
        <div className="mr-auto">
          <p className="landing-display text-lg font-black">{t("landing.demo.project", locale)}</p>
          <p className="text-xs text-[#6b5a99]">{t("landing.demo.members", locale)}</p>
        </div>
        <span className="flex items-center gap-1.5 rounded-full bg-[#c9f5e6] px-2.5 py-1 text-xs font-bold text-[#0f6b4d]">
          <span aria-hidden="true" className="size-2 animate-pulse rounded-full bg-[#14a874] motion-reduce:animate-none" />
          {t("landing.demo.live", locale)}
        </span>
      </div>
      <ul className="flex flex-col divide-y divide-[#efe8ff]">
        {DEMO_TASKS.map((task) => (
          <DemoTask key={task.label} {...task} />
        ))}
      </ul>
    </figure>
  );
}

function DemoTask({ label, done, who, tone, due, agent }: (typeof DEMO_TASKS)[number]) {
  const locale = useLocale();
  return (
    <li className="flex items-start gap-3 py-3">
      <span
        aria-hidden="true"
        className={cn(
          "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border-2",
          done ? "border-[#7b5cff] bg-[#7b5cff] text-white" : "border-[#cbbff0]",
        )}
      >
        {done && <CheckIcon className="size-3.5" strokeWidth={3.5} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn("block text-sm font-medium", done && "text-[#9a8cc4] line-through")}>{t(label, locale)}</span>
        {agent && (
          <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-[#efe8ff] px-2 py-0.5 text-xs font-semibold text-[#5a3fd6]">
            <SparklesIcon aria-hidden="true" className="size-3" />
            {t("landing.demo.agent", locale)}
          </span>
        )}
      </span>
      {due && <span className="rounded-full bg-[#ffe1dc] px-2 py-0.5 text-xs font-bold text-[#c2456b]">{t("landing.demo.due", locale)}</span>}
      <span aria-hidden="true" className={cn("flex size-6 shrink-0 items-center justify-center rounded-full text-[0.6875rem] font-black text-[#2a1060]", tone)}>
        {who}
      </span>
    </li>
  );
}

function LandingFooter() {
  const locale = useLocale();
  return (
    <footer className="bg-[#1d0f45] pb-[env(safe-area-inset-bottom)] text-white/70">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-8 text-sm sm:px-6">
        <span className="mr-auto flex items-center gap-2">
          <LandingMascot id="footer" className="size-6 drop-shadow-none" />
          <span className="landing-display font-black text-white">A1 Todo</span>
          <span>· {t("landing.footer.made", locale)}</span>
        </span>
        <a href={LANDING_REPO_URL} className="text-white/70 no-underline hover:text-white">GitHub</a>
        <a href={LICENSE_URL} className="text-white/70 no-underline hover:text-white">{t("landing.footer.license", locale)}</a>
        <a href={`mailto:${CONTACT_EMAIL}`} className="text-white/70 no-underline hover:text-white">{t("landing.footer.contact", locale)}</a>
      </div>
    </footer>
  );
}
