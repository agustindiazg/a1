import "@fontsource-variable/jetbrains-mono/wght.css";
import { useState } from "react";
import { CheckIcon, LanguagesIcon } from "lucide-react";
import { setLocale, t, useLocale } from "@/lib/i18n";
import { goToSignedOut } from "@/lib/signed-out-nav";
import { CopyLine, landingMcpUrl } from "./LandingCopyUrl";
import { GuestButton, LANDING_REPO_URL } from "./LandingGuestButton";
import { Agents, ClosingCta, Features, OUTLINE_BUTTON, OpenSource } from "./LandingSections";
import { Terminal } from "./LandingTerminal";

const LICENSE_URL = `${LANDING_REPO_URL}/blob/main/LICENSE`;
const CONTACT_EMAIL = "hello@cientocincostudio.com";

/** The public home page for signed-out visitors at "/". Signed-in users never see it. */
export function LandingPage() {
  return (
    <div className="landing h-full overflow-y-auto overscroll-y-contain bg-[#0b0c0e] text-[#d4d4d8] [-webkit-overflow-scrolling:touch]">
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

const NAV_LINK = "rounded-md px-3 py-2 text-sm text-[#a1a1aa] no-underline transition-colors hover:bg-white/5 hover:text-white";

function LandingHeader() {
  const locale = useLocale();
  const other = locale === "es" ? "en" : "es";
  return (
    <header className="landing-mono sticky top-0 z-20 border-b border-white/10 bg-[#0b0c0e]/90 pt-[env(safe-area-inset-top)] text-sm backdrop-blur">
      <nav aria-label={t("landing.nav", locale)} className="mx-auto flex h-14 max-w-6xl items-center gap-1 px-4 sm:px-6">
        <a href="/" className="mr-auto flex items-center gap-2 font-semibold text-white no-underline">
          <span aria-hidden="true" className="text-[#0a84ff]">▍</span>a1 todo
        </a>
        <button type="button" className={`${NAV_LINK} flex items-center gap-2`} aria-label={t("landing.switchLanguageLabel", locale)} onClick={() => setLocale(other)}>
          <LanguagesIcon aria-hidden="true" className="size-4" />
          <span className="hidden sm:inline">{t("landing.switchLanguage", locale)}</span>
        </button>
        <a href={LANDING_REPO_URL} className={`${NAV_LINK} hidden sm:inline`}>github</a>
        <button type="button" className={`${NAV_LINK} text-white`} onClick={() => goToSignedOut("/login")}>
          {t("landing.signIn", locale)}
        </button>
      </nav>
    </header>
  );
}

function Hero() {
  const locale = useLocale();
  return (
    <section className="relative overflow-hidden">
      <div className="relative mx-auto flex max-w-4xl flex-col items-center gap-6 px-4 pt-12 pb-8 text-center sm:px-6 md:pt-12">
        <p className="landing-mono text-xs tracking-wide text-[#a1a1aa] uppercase">{t("landing.badge", locale)}</p>
        <h1 className="text-4xl leading-none font-semibold tracking-tight text-balance text-white sm:text-6xl">{t("landing.title", locale)}</h1>
        <p className="max-w-2xl text-base leading-6 text-pretty text-[#a1a1aa]">{t("landing.subtitle", locale)}</p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <GuestButton buttonClassName="landing-mono inline-flex h-10 items-center gap-2 rounded-md bg-white px-4 text-sm font-semibold text-[#0b0c0e] transition-colors hover:bg-white/90" />
          <CopyMcpButton />
        </div>
        <CopyLine
          prefix="$"
          text={`claude mcp add --transport http a1-todo ${landingMcpUrl()}`}
          className="landing-mono w-full max-w-2xl rounded-md border border-white/10 bg-white/[0.03] py-2 pr-2 pl-4 text-left text-xs text-[#a1a1aa] sm:text-sm"
        />
        <p className="text-sm text-[#a1a1aa]">
          {t("landing.haveAccount", locale)}{" "}
          <button type="button" className="font-medium text-white underline underline-offset-4" onClick={() => goToSignedOut("/login")}>
            {t("landing.signIn", locale)}
          </button>
        </p>
      </div>
      <div className="relative mx-auto max-w-5xl px-4 pb-12 sm:px-6">
        <Terminal />
      </div>
    </section>
  );
}

function CopyMcpButton() {
  const locale = useLocale();
  const [copied, setCopied] = useState(false);

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(landingMcpUrl());
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      className={OUTLINE_BUTTON}
      onClick={() => void onCopy()}
    >
      {copied && <CheckIcon aria-hidden="true" className="size-4" />}
      {copied ? t("landing.copied", locale) : t("landing.copyMcp", locale)}
    </button>
  );
}

function LandingFooter() {
  const locale = useLocale();
  return (
    <footer className="landing-mono border-t border-white/10 pb-[env(safe-area-inset-bottom)] text-xs text-[#a1a1aa]">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-8 sm:px-6">
        <span className="mr-auto">
          <span className="text-[#0a84ff]">▍</span>a1 todo · {t("landing.footer.made", locale)}
        </span>
        <a href={LANDING_REPO_URL} className="text-[#a1a1aa] no-underline hover:text-white">github</a>
        <a href={LICENSE_URL} className="text-[#a1a1aa] no-underline hover:text-white">{t("landing.footer.license", locale)}</a>
        <a href={`/privacy.html#${locale}`} className="text-[#a1a1aa] no-underline hover:text-white">{t("landing.footer.privacy", locale)}</a>
        <a href={`/support.html#${locale}`} className="text-[#a1a1aa] no-underline hover:text-white">{t("landing.footer.support", locale)}</a>
        <a href={`mailto:${CONTACT_EMAIL}`} className="text-[#a1a1aa] no-underline hover:text-white">{t("landing.footer.contact", locale)}</a>
      </div>
    </footer>
  );
}
