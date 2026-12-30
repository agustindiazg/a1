import { ArrowUpRightIcon } from "lucide-react";
import { t, useLocale, type I18nKey } from "@/lib/i18n";
import { CopyLine } from "./LandingCopyUrl";
import { GuestButton, LANDING_REPO_URL } from "./LandingGuestButton";

/** Thin-bordered button look used for the second call to action. */
export const OUTLINE_BUTTON = "landing-mono inline-flex h-10 items-center gap-2 rounded-md border border-white/15 bg-transparent px-4 text-sm font-medium text-white transition-colors hover:bg-white/5";

const FEATURES: { flag: string; title: I18nKey; body: I18nKey }[] = [
  { flag: "--live", title: "landing.features.live", body: "landing.features.liveBody" },
  { flag: "--offline", title: "landing.features.offline", body: "landing.features.offlineBody" },
  { flag: "--share", title: "landing.features.share", body: "landing.features.shareBody" },
  { flag: "--notes", title: "landing.features.notes", body: "landing.features.notesBody" },
  { flag: "--capture", title: "landing.features.capture", body: "landing.features.captureBody" },
  { flag: "--keys", title: "landing.features.keyboard", body: "landing.features.keyboardBody" },
];

function SectionTitle({ hash, children }: { hash: string; children: string }) {
  return (
    <h2 className="text-2xl font-semibold tracking-tight text-balance text-white">
      <span aria-hidden="true" className="landing-mono mr-3 text-sm text-[#0a84ff]">{hash}</span>
      {children}
    </h2>
  );
}

export function Features() {
  const locale = useLocale();
  return (
    <section className="mx-auto max-w-6xl px-4 pb-12 sm:px-6">
      <SectionTitle hash="01">{t("landing.features.title", locale)}</SectionTitle>
      <ul className="mt-6 grid overflow-hidden rounded-lg border border-white/10 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map(({ flag, title, body }) => (
          <li key={title} className="flex flex-col gap-2 border-white/10 p-6 [&:not(:last-child)]:border-b sm:[&:nth-child(odd)]:border-r lg:border-r lg:[&:nth-child(3n)]:border-r-0">
            <code className="landing-mono w-fit bg-transparent p-0 text-xs text-[#64b0ff]">{flag}</code>
            <h3 className="text-base font-semibold text-white">{t(title, locale)}</h3>
            <p className="text-sm text-pretty text-[#a1a1aa]">{t(body, locale)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

const AGENT_POINTS: { scope: string; title: I18nKey; body: I18nKey }[] = [
  { scope: "scope: read | write", title: "landing.agents.readonly", body: "landing.agents.readonlyBody" },
  { scope: "projects: [ … ]", title: "landing.agents.projects", body: "landing.agents.projectsBody" },
  { scope: "expires_at: …", title: "landing.agents.expire", body: "landing.agents.expireBody" },
];

const CLIENTS = ["claude", "claude-code", "chatgpt", "codex", "cursor"];

export function Agents() {
  const locale = useLocale();
  return (
    <section className="mx-auto max-w-6xl px-4 pb-12 sm:px-6">
      <SectionTitle hash="02">{t("landing.agents.title", locale)}</SectionTitle>
      <p className="mt-4 max-w-2xl text-base text-pretty text-[#a1a1aa]">{t("landing.agents.body", locale)}</p>
      <ul className="mt-6 grid gap-4 md:grid-cols-3">
        {AGENT_POINTS.map(({ scope, title, body }) => (
          <li key={title} className="flex flex-col gap-2 rounded-lg border border-white/10 bg-white/[0.02] p-6">
            <code className="landing-mono w-fit rounded-sm bg-white/[0.06] px-2 py-1 text-xs text-[#64b0ff]">{scope}</code>
            <h3 className="mt-1 text-base font-semibold text-white">{t(title, locale)}</h3>
            <p className="text-sm text-pretty text-[#a1a1aa]">{t(body, locale)}</p>
          </li>
        ))}
      </ul>
      <p className="landing-mono mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-[#a1a1aa]">
        <span>{t("landing.agents.clients", locale)}:</span>
        {CLIENTS.map((name) => (
          <span key={name} className="text-white">{name}</span>
        ))}
      </p>
    </section>
  );
}

export function OpenSource() {
  const locale = useLocale();
  return (
    <section className="mx-auto max-w-6xl px-4 pb-12 sm:px-6">
      <div className="grid items-center gap-8 rounded-lg border border-white/10 bg-white/[0.02] p-8 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          <SectionTitle hash="03">{t("landing.oss.title", locale)}</SectionTitle>
          <p className="text-base text-pretty text-[#a1a1aa]">{t("landing.oss.body", locale)}</p>
          <p className="landing-mono text-xs text-[#a1a1aa]">{t("landing.oss.story", locale)}</p>
        </div>
        <div className="flex flex-col gap-3">
          <CopyLine prefix="$" text={`git clone ${LANDING_REPO_URL}`} className="landing-mono rounded-md border border-white/10 bg-black/40 py-2 pr-2 pl-4 text-sm text-[#d4d4d8]" />
          <a href={LANDING_REPO_URL} className="landing-mono inline-flex w-fit items-center gap-2 text-sm text-[#64b0ff] no-underline hover:text-white">
            {t("landing.oss.star", locale)}
            <ArrowUpRightIcon aria-hidden="true" className="size-4" />
          </a>
        </div>
      </div>
    </section>
  );
}

export function ClosingCta() {
  const locale = useLocale();
  return (
    <section className="border-t border-white/10 px-4 py-12 sm:px-6">
      <div className="mx-auto flex max-w-2xl flex-col items-center gap-4 text-center">
        <h2 className="text-2xl font-semibold tracking-tight text-balance text-white sm:text-4xl">{t("landing.cta.title", locale)}</h2>
        <p className="text-base text-pretty text-[#a1a1aa]">{t("landing.cta.body", locale)}</p>
        <GuestButton className="mt-2 items-center" buttonClassName="landing-mono inline-flex h-10 items-center gap-2 rounded-md bg-white px-4 text-sm font-semibold text-[#0b0c0e] transition-colors hover:bg-white/90" />
      </div>
    </section>
  );
}
