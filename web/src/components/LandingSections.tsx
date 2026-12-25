import { ArrowUpRightIcon } from "lucide-react";
import { t, useLocale, type I18nKey } from "@/lib/i18n";
import { CopyLine } from "./LandingCopyUrl";
import { GuestButton, LANDING_REPO_URL } from "./LandingGuestButton";

/** Thin-bordered button look used for the second call to action. */
export const OUTLINE_BUTTON = "landing-mono h-11 rounded-lg border border-white/15 bg-transparent px-5 text-sm font-semibold text-white hover:bg-white/5";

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
    <h2 className="text-2xl font-semibold tracking-tight text-balance text-white sm:text-3xl">
      <span aria-hidden="true" className="landing-mono mr-3 text-base text-indigo-400">{hash}</span>
      {children}
    </h2>
  );
}

export function Features() {
  const locale = useLocale();
  return (
    <section className="mx-auto max-w-6xl px-4 pb-20 sm:px-6">
      <SectionTitle hash="01">{t("landing.features.title", locale)}</SectionTitle>
      <ul className="mt-8 grid overflow-hidden rounded-xl border border-white/10 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map(({ flag, title, body }) => (
          <li key={title} className="flex flex-col gap-2 border-white/10 p-6 [&:not(:last-child)]:border-b sm:[&:nth-child(odd)]:border-r lg:border-r lg:[&:nth-child(3n)]:border-r-0">
            <code className="landing-mono w-fit bg-transparent p-0 text-xs text-indigo-300">{flag}</code>
            <h3 className="font-semibold text-white">{t(title, locale)}</h3>
            <p className="text-sm text-pretty text-zinc-400">{t(body, locale)}</p>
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
    <section className="mx-auto max-w-6xl px-4 pb-20 sm:px-6">
      <SectionTitle hash="02">{t("landing.agents.title", locale)}</SectionTitle>
      <p className="mt-4 max-w-2xl text-pretty text-zinc-400">{t("landing.agents.body", locale)}</p>
      <ul className="mt-8 grid gap-4 md:grid-cols-3">
        {AGENT_POINTS.map(({ scope, title, body }) => (
          <li key={title} className="flex flex-col gap-2 rounded-xl border border-white/10 bg-white/[0.02] p-6">
            <code className="landing-mono w-fit rounded bg-indigo-500/10 px-2 py-0.5 text-xs text-indigo-300">{scope}</code>
            <h3 className="mt-1 font-semibold text-white">{t(title, locale)}</h3>
            <p className="text-sm text-pretty text-zinc-400">{t(body, locale)}</p>
          </li>
        ))}
      </ul>
      <p className="landing-mono mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-zinc-500">
        <span>{t("landing.agents.clients", locale)}:</span>
        {CLIENTS.map((name) => (
          <span key={name} className="text-zinc-300">{name}</span>
        ))}
      </p>
    </section>
  );
}

export function OpenSource() {
  const locale = useLocale();
  return (
    <section className="mx-auto max-w-6xl px-4 pb-20 sm:px-6">
      <div className="grid items-center gap-8 rounded-xl border border-white/10 bg-gradient-to-br from-indigo-500/10 to-transparent p-8 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          <SectionTitle hash="03">{t("landing.oss.title", locale)}</SectionTitle>
          <p className="text-pretty text-zinc-400">{t("landing.oss.body", locale)}</p>
          <p className="landing-mono text-xs text-zinc-500">{t("landing.oss.story", locale)}</p>
        </div>
        <div className="flex flex-col gap-3">
          <CopyLine prefix="$" text={`git clone ${LANDING_REPO_URL}`} className="landing-mono rounded-lg border border-white/10 bg-black/40 py-2.5 pr-2 pl-4 text-zinc-300" />
          <a href={LANDING_REPO_URL} className="landing-mono inline-flex w-fit items-center gap-2 text-sm text-indigo-300 no-underline hover:text-indigo-200">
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
    <section className="border-t border-white/5 px-4 py-20 sm:px-6">
      <div className="mx-auto flex max-w-2xl flex-col items-center gap-4 text-center">
        <h2 className="text-3xl font-semibold tracking-tight text-balance text-white sm:text-4xl">{t("landing.cta.title", locale)}</h2>
        <p className="text-pretty text-zinc-400">{t("landing.cta.body", locale)}</p>
        <GuestButton className="mt-2 items-center" buttonClassName="landing-mono h-11 rounded-lg bg-white px-5 text-sm font-semibold text-black hover:bg-zinc-200" />
      </div>
    </section>
  );
}
