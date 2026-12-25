import { ArrowUpRightIcon } from "lucide-react";
import type { ReactNode } from "react";
import { t, useLocale, type I18nKey } from "@/lib/i18n";
import { GuestButton, LANDING_REPO_URL } from "./LandingGuestButton";

/** Dark ink button used for the landing's calls to action. */
export const INK_BUTTON = "h-11 rounded-md bg-[#1d1a16] px-5 font-medium text-[#f4efe4] shadow-none hover:bg-[#3a342c]";

/** A notebook section: a numbered label in the margin, then the content. */
function Section({ number, label, title, children }: { number: string; label: I18nKey; title: I18nKey; children: ReactNode }) {
  const locale = useLocale();
  return (
    <section className="border-b border-[#1d1a16]/10">
      <div className="mx-auto grid max-w-6xl gap-8 px-4 py-16 sm:px-6 md:py-20 lg:grid-cols-[12rem_1fr]">
        <p className="font-mono text-xs tracking-wider text-[#b4532a] uppercase lg:pt-5">
          § {number} · {t(label, locale)}
        </p>
        <div className="flex flex-col gap-8">
          <h2 className="landing-serif text-4xl leading-tight text-balance sm:text-5xl">{t(title, locale)}</h2>
          {children}
        </div>
      </div>
    </section>
  );
}

const STEPS: { title: I18nKey; body: I18nKey }[] = [
  { title: "landing.steps.make", body: "landing.steps.makeBody" },
  { title: "landing.steps.share", body: "landing.steps.shareBody" },
  { title: "landing.steps.agent", body: "landing.steps.agentBody" },
];

export function Steps() {
  const locale = useLocale();
  return (
    <Section number="01" label="landing.nb.how" title="landing.steps.title">
      <ol className="grid gap-8 md:grid-cols-3 md:gap-0 md:divide-x md:divide-[#1d1a16]/10">
        {STEPS.map((step, index) => (
          <li key={step.title} className="flex flex-col gap-2 md:px-6 md:first:pl-0">
            <span className="landing-serif text-5xl text-[#b4532a] italic">{index + 1}.</span>
            <h3 className="font-semibold">{t(step.title, locale)}</h3>
            <p className="text-pretty text-[#4a4238]">{t(step.body, locale)}</p>
          </li>
        ))}
      </ol>
    </Section>
  );
}

const FEATURES: { title: I18nKey; body: I18nKey }[] = [
  { title: "landing.features.live", body: "landing.features.liveBody" },
  { title: "landing.features.offline", body: "landing.features.offlineBody" },
  { title: "landing.features.share", body: "landing.features.shareBody" },
  { title: "landing.features.notes", body: "landing.features.notesBody" },
  { title: "landing.features.capture", body: "landing.features.captureBody" },
  { title: "landing.features.keyboard", body: "landing.features.keyboardBody" },
];

export function Features() {
  const locale = useLocale();
  return (
    <Section number="02" label="landing.nb.what" title="landing.features.title">
      <dl className="grid gap-x-12 sm:grid-cols-2">
        {FEATURES.map(({ title, body }) => (
          <div key={title} className="flex flex-col gap-1 border-t border-[#1d1a16]/15 py-5">
            <dt className="font-semibold">{t(title, locale)}</dt>
            <dd className="text-pretty text-[#4a4238]">{t(body, locale)}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

const AGENT_ROWS: { title: I18nKey; body: I18nKey }[] = [
  { title: "landing.agents.readonly", body: "landing.agents.readonlyBody" },
  { title: "landing.agents.projects", body: "landing.agents.projectsBody" },
  { title: "landing.agents.expire", body: "landing.agents.expireBody" },
];

export function Agents() {
  const locale = useLocale();
  return (
    <Section number="03" label="landing.nb.agents" title="landing.agents.title">
      <div className="grid gap-10 lg:grid-cols-[1fr_1.2fr]">
        <div className="flex flex-col gap-4">
          <p className="text-lg text-pretty text-[#4a4238]">{t("landing.agents.body", locale)}</p>
          <p className="font-mono text-xs text-[#6b6256]">
            {t("landing.agents.clients", locale)}: Claude, Claude Code, ChatGPT, Codex, Cursor
          </p>
        </div>
        <table className="w-full border-collapse self-start text-left">
          <tbody>
            {AGENT_ROWS.map(({ title, body }) => (
              <tr key={title} className="border-t border-[#1d1a16]/15 align-top last:border-b">
                <th scope="row" className="w-2/5 py-4 pr-4 font-semibold">{t(title, locale)}</th>
                <td className="py-4 text-sm text-pretty text-[#4a4238]">{t(body, locale)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

export function OpenSource() {
  const locale = useLocale();
  return (
    <Section number="04" label="landing.nb.oss" title="landing.oss.title">
      <div className="flex max-w-2xl flex-col items-start gap-5">
        <p className="text-lg text-pretty text-[#4a4238]">{t("landing.oss.body", locale)}</p>
        <p className="landing-serif text-2xl text-pretty italic">{t("landing.oss.story", locale)}</p>
        <a href={LANDING_REPO_URL} className="inline-flex items-center gap-1.5 font-medium text-[#1d1a16] underline decoration-[#b4532a] decoration-2 underline-offset-4">
          {t("landing.oss.star", locale)}
          <ArrowUpRightIcon aria-hidden="true" className="size-4" />
        </a>
      </div>
    </Section>
  );
}

export function ClosingCta() {
  const locale = useLocale();
  return (
    <section className="px-4 py-20 sm:px-6">
      <div className="mx-auto flex max-w-2xl flex-col items-center gap-5 text-center">
        <h2 className="landing-serif text-5xl leading-tight text-balance italic">{t("landing.cta.title", locale)}</h2>
        <p className="text-pretty text-[#4a4238]">{t("landing.cta.body", locale)}</p>
        <GuestButton className="items-center" buttonClassName={INK_BUTTON} />
      </div>
    </section>
  );
}
