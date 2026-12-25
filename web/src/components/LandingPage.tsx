import { ArrowUpRightIcon, CheckIcon, LanguagesIcon, MoveLeftIcon, StarIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { setLocale, t, useLocale } from "@/lib/i18n";
import { goToSignedOut } from "@/lib/signed-out-nav";
import { GuestButton, LANDING_REPO_URL } from "./LandingGuestButton";
import { Agents, ClosingCta, Features, OpenSource, PRIMARY_BUTTON } from "./LandingSections";
import { TryList } from "./LandingTryList";

const LICENSE_URL = `${LANDING_REPO_URL}/blob/main/LICENSE`;
const CONTACT_EMAIL = "hello@cientocincostudio.com";

/** The public home page for signed-out visitors at "/". Signed-in users never see it. */
export function LandingPage() {
  return (
    <div className="landing h-full overflow-y-auto overscroll-y-contain bg-white text-zinc-900 [-webkit-overflow-scrolling:touch]">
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

/** The A1 mark: a checked box. */
function LandingLogo({ className = "size-7" }: { className?: string }) {
  return (
    <span aria-hidden="true" className={`flex items-center justify-center rounded-lg bg-indigo-600 text-white ${className}`}>
      <CheckIcon className="size-4" strokeWidth={3} />
    </span>
  );
}

function LandingHeader() {
  const locale = useLocale();
  const other = locale === "es" ? "en" : "es";
  return (
    <header className="sticky top-0 z-20 border-b border-zinc-200/70 bg-white/80 pt-[env(safe-area-inset-top)] backdrop-blur">
      <nav aria-label={t("landing.nav", locale)} className="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4 sm:px-6">
        <a href="/" className="mr-auto flex items-center gap-2 font-semibold text-zinc-900 no-underline">
          <LandingLogo />
          A1 Todo
        </a>
        <Button variant="ghost" size="sm" aria-label={t("landing.switchLanguageLabel", locale)} onClick={() => setLocale(other)}>
          <LanguagesIcon aria-hidden="true" />
          <span className="hidden sm:inline">{t("landing.switchLanguage", locale)}</span>
        </Button>
        <a href={LANDING_REPO_URL} className={buttonVariants({ variant: "ghost", size: "sm", className: "hidden items-center gap-2 whitespace-nowrap no-underline sm:inline-flex" })}>
          GitHub
        </a>
        <Button variant="outline" size="sm" onClick={() => goToSignedOut("/login")}>
          {t("landing.signIn", locale)}
        </Button>
      </nav>
    </header>
  );
}

function Hero() {
  const locale = useLocale();
  return (
    <section className="relative overflow-hidden bg-gradient-to-b from-indigo-50/70 to-white">
      <div className="mx-auto grid max-w-6xl items-center gap-12 px-4 pt-14 pb-20 sm:px-6 md:pt-20 lg:grid-cols-[1fr_1.05fr]">
        <div className="flex flex-col items-start gap-6">
          <span className="rounded-full border border-indigo-200 bg-white px-3 py-1 text-[0.8125rem] font-medium text-indigo-700">{t("landing.badge", locale)}</span>
          <h1 className="text-4xl leading-[1.05] font-bold tracking-tight text-balance sm:text-6xl">{t("landing.title", locale)}</h1>
          <p className="max-w-xl text-lg text-pretty text-zinc-600">{t("landing.subtitle", locale)}</p>
          <div className="flex flex-wrap items-start gap-3">
            <GuestButton buttonClassName={PRIMARY_BUTTON} />
            <a href={LANDING_REPO_URL} className={buttonVariants({ variant: "outline", size: "lg", className: "inline-flex h-11 items-center gap-2 rounded-lg px-5 whitespace-nowrap no-underline" })}>
              <StarIcon aria-hidden="true" />
              {t("landing.github", locale)}
              <ArrowUpRightIcon aria-hidden="true" />
            </a>
          </div>
          <p className="text-sm text-zinc-500">
            {t("landing.guestNote", locale)} {t("landing.haveAccount", locale)}{" "}
            <button type="button" className="font-medium text-zinc-900 underline underline-offset-4" onClick={() => goToSignedOut("/login")}>
              {t("landing.signIn", locale)}
            </button>
          </p>
        </div>
        <div className="flex flex-col gap-3">
          <TryList />
          <p className="flex items-center gap-2 text-sm text-zinc-500">
            <MoveLeftIcon aria-hidden="true" className="size-4 rotate-90 text-indigo-500" />
            <span>
              <span className="font-semibold text-indigo-700">{t("landing.try.arrow", locale)}.</span> {t("landing.try.hint", locale)}
            </span>
          </p>
        </div>
      </div>
    </section>
  );
}

function LandingFooter() {
  const locale = useLocale();
  return (
    <footer className="border-t border-zinc-200 pb-[env(safe-area-inset-bottom)] text-zinc-500">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-8 text-sm sm:px-6">
        <span className="mr-auto flex items-center gap-2">
          <LandingLogo className="size-6" />
          <span className="font-semibold text-zinc-900">A1 Todo</span>
          <span>· {t("landing.footer.made", locale)}</span>
        </span>
        <a href={LANDING_REPO_URL} className="text-zinc-500 no-underline hover:text-zinc-900">GitHub</a>
        <a href={LICENSE_URL} className="text-zinc-500 no-underline hover:text-zinc-900">{t("landing.footer.license", locale)}</a>
        <a href={`mailto:${CONTACT_EMAIL}`} className="text-zinc-500 no-underline hover:text-zinc-900">{t("landing.footer.contact", locale)}</a>
      </div>
    </footer>
  );
}
