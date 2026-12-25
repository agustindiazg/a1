import "@fontsource/instrument-serif/400.css";
import "@fontsource/instrument-serif/400-italic.css";
import { ArrowUpRightIcon, CheckIcon, LanguagesIcon, SparklesIcon } from "lucide-react";
import { setLocale, t, useLocale, type I18nKey } from "@/lib/i18n";
import { goToSignedOut } from "@/lib/signed-out-nav";
import { cn } from "@/lib/utils";
import { GuestButton, LANDING_REPO_URL } from "./LandingGuestButton";
import { Agents, ClosingCta, Features, INK_BUTTON, OpenSource, Steps } from "./LandingSections";

const LICENSE_URL = `${LANDING_REPO_URL}/blob/main/LICENSE`;
const CONTACT_EMAIL = "hello@cientocincostudio.com";

/** The public home page for signed-out visitors at "/". Signed-in users never see it. */
export function LandingPage() {
  return (
    <div className="landing h-full overflow-y-auto overscroll-y-contain bg-[#f4efe4] text-[#1d1a16] [-webkit-overflow-scrolling:touch]">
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

const NAV_LINK = "font-mono text-xs uppercase tracking-wider text-[#6b6256] no-underline hover:text-[#1d1a16]";

function LandingHeader() {
  const locale = useLocale();
  const other = locale === "es" ? "en" : "es";
  return (
    <header className="sticky top-0 z-20 border-b border-[#1d1a16]/10 bg-[#f4efe4]/90 pt-[env(safe-area-inset-top)] backdrop-blur">
      <nav aria-label={t("landing.nav", locale)} className="mx-auto flex h-14 max-w-6xl items-center gap-5 px-4 sm:px-6">
        <a href="/" className="landing-serif mr-auto text-2xl text-[#1d1a16] italic no-underline">A1 Todo</a>
        <button type="button" className={cn(NAV_LINK, "flex items-center gap-1.5")} aria-label={t("landing.switchLanguageLabel", locale)} onClick={() => setLocale(other)}>
          <LanguagesIcon aria-hidden="true" className="size-3.5" />
          <span className="hidden sm:inline">{t("landing.switchLanguage", locale)}</span>
        </button>
        <a href={LANDING_REPO_URL} className={cn(NAV_LINK, "hidden sm:inline")}>GitHub</a>
        <button type="button" className={NAV_LINK} onClick={() => goToSignedOut("/login")}>{t("landing.signIn", locale)}</button>
      </nav>
    </header>
  );
}

const GRID_PAPER = "bg-[linear-gradient(#e6dfcf_1px,transparent_1px),linear-gradient(90deg,#e6dfcf_1px,transparent_1px)] bg-[size:28px_28px]";

function Hero() {
  const locale = useLocale();
  return (
    <section className={cn("border-b border-[#1d1a16]/10", GRID_PAPER)}>
      <div className="mx-auto grid max-w-6xl items-center gap-14 px-4 pt-16 pb-20 sm:px-6 md:pt-24 lg:grid-cols-[1.1fr_1fr]">
        <div className="flex flex-col items-start gap-6">
          <span className="font-mono text-xs tracking-wider text-[#b4532a] uppercase">{t("landing.badge", locale)}</span>
          <h1 className="landing-serif text-5xl leading-[1.02] text-balance italic sm:text-7xl">{t("landing.title", locale)}</h1>
          <p className="max-w-xl text-lg text-pretty text-[#4a4238]">{t("landing.subtitle", locale)}</p>
          <div className="flex flex-wrap items-center gap-5">
            <GuestButton buttonClassName={INK_BUTTON} />
            <a href={LANDING_REPO_URL} className="inline-flex items-center gap-1.5 font-medium text-[#1d1a16] underline decoration-[#b4532a] decoration-2 underline-offset-4">
              {t("landing.github", locale)}
              <ArrowUpRightIcon aria-hidden="true" className="size-4" />
            </a>
          </div>
          <p className="text-sm text-[#6b6256]">
            {t("landing.guestNote", locale)} {t("landing.haveAccount", locale)}{" "}
            <button type="button" className="text-[#1d1a16] underline underline-offset-4" onClick={() => goToSignedOut("/login")}>{t("landing.signIn", locale)}</button>
          </p>
        </div>
        <figure className="flex flex-col gap-3">
          <DemoProject />
          <figcaption className="font-mono text-xs text-[#6b6256]">{t("landing.nb.fig", locale)}</figcaption>
        </figure>
      </div>
    </section>
  );
}

const DEMO_TASKS: { label: I18nKey; done: boolean; due?: boolean; agent?: boolean }[] = [
  { label: "landing.demo.task1", done: true },
  { label: "landing.demo.task2", done: false, due: true },
  { label: "landing.demo.task3", done: false, agent: true },
  { label: "landing.demo.task4", done: false },
];

/** A static picture of a shared project, drawn like a page from a notebook. */
function DemoProject() {
  const locale = useLocale();
  return (
    <div aria-label={t("landing.demo.label", locale)} role="img" className="rounded-md border border-[#1d1a16]/15 bg-[#fffdf8] p-6 shadow-[6px_6px_0_rgba(29,26,22,0.08)]">
      <div className="mb-4 flex items-baseline justify-between border-b border-[#1d1a16]/10 pb-3">
        <p className="landing-serif text-3xl">{t("landing.demo.project", locale)}</p>
        <p className="font-mono text-xs text-[#6b6256]">{t("landing.demo.members", locale)} · <span className="text-[#3f7a4f]">● {t("landing.demo.live", locale)}</span></p>
      </div>
      <ul className="flex flex-col gap-3">
        {DEMO_TASKS.map(({ label, done, due, agent }) => (
          <li key={label} className="flex items-start gap-3 text-[0.9375rem]">
            <span aria-hidden="true" className={cn("mt-0.5 flex size-[1.125rem] shrink-0 items-center justify-center rounded-[3px] border-[1.5px] border-[#1d1a16]", done && "bg-[#1d1a16] text-[#f4efe4]")}>
              {done && <CheckIcon className="size-3" strokeWidth={3.5} />}
            </span>
            <span className={cn("flex-1", done && "text-[#9a9183] line-through")}>
              {t(label, locale)}
              {agent && (
                <span className="ml-2 inline-flex items-center gap-1 font-mono text-[0.6875rem] text-[#b4532a]">
                  <SparklesIcon aria-hidden="true" className="size-3" />
                  {t("landing.demo.agent", locale)}
                </span>
              )}
            </span>
            {due && <span className="font-mono text-xs text-[#b4532a]">{t("landing.demo.due", locale)}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function LandingFooter() {
  const locale = useLocale();
  return (
    <footer className="border-t border-[#1d1a16]/10 pb-[env(safe-area-inset-bottom)]">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-8 sm:px-6">
        <span className="mr-auto flex items-baseline gap-2 text-sm text-[#6b6256]">
          <span className="landing-serif text-xl text-[#1d1a16] italic">A1 Todo</span>
          <span>{t("landing.footer.made", locale)}</span>
        </span>
        <a href={LANDING_REPO_URL} className={NAV_LINK}>GitHub</a>
        <a href={LICENSE_URL} className={NAV_LINK}>{t("landing.footer.license", locale)}</a>
        <a href={`mailto:${CONTACT_EMAIL}`} className={NAV_LINK}>{t("landing.footer.contact", locale)}</a>
      </div>
    </footer>
  );
}
