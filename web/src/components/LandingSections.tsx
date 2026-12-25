import {
  ArrowUpRightIcon,
  ClockIcon,
  KeyboardIcon,
  Link2Icon,
  LockIcon,
  NotebookTextIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SparklesIcon,
  StarIcon,
  WifiOffIcon,
  type LucideIcon,
} from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { t, useLocale, type I18nKey } from "@/lib/i18n";
import { CopyLine, landingMcpUrl } from "./LandingCopyUrl";
import { GuestButton, LANDING_REPO_URL } from "./LandingGuestButton";

/** Primary button look shared by the landing's calls to action. */
export const PRIMARY_BUTTON = "h-11 rounded-lg bg-indigo-600 px-5 font-semibold text-white shadow-sm hover:bg-indigo-500";

const FEATURES: { icon: LucideIcon; title: I18nKey; body: I18nKey }[] = [
  { icon: RefreshCwIcon, title: "landing.features.live", body: "landing.features.liveBody" },
  { icon: WifiOffIcon, title: "landing.features.offline", body: "landing.features.offlineBody" },
  { icon: Link2Icon, title: "landing.features.share", body: "landing.features.shareBody" },
  { icon: NotebookTextIcon, title: "landing.features.notes", body: "landing.features.notesBody" },
  { icon: SparklesIcon, title: "landing.features.capture", body: "landing.features.captureBody" },
  { icon: KeyboardIcon, title: "landing.features.keyboard", body: "landing.features.keyboardBody" },
];

export function Features() {
  const locale = useLocale();
  return (
    <section className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
      <h2 className="text-3xl font-bold tracking-tight text-balance sm:text-4xl">{t("landing.features.title", locale)}</h2>
      <ul className="mt-10 grid gap-x-10 gap-y-9 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map(({ icon: Icon, title, body }) => (
          <li key={title} className="flex flex-col gap-2">
            <span aria-hidden="true" className="flex size-10 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600">
              <Icon className="size-5" />
            </span>
            <h3 className="mt-1 font-semibold">{t(title, locale)}</h3>
            <p className="text-sm text-pretty text-zinc-600">{t(body, locale)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

const AGENT_POINTS: { icon: LucideIcon; title: I18nKey; body: I18nKey }[] = [
  { icon: ShieldCheckIcon, title: "landing.agents.readonly", body: "landing.agents.readonlyBody" },
  { icon: LockIcon, title: "landing.agents.projects", body: "landing.agents.projectsBody" },
  { icon: ClockIcon, title: "landing.agents.expire", body: "landing.agents.expireBody" },
];

const CLIENTS = ["Claude", "Claude Code", "ChatGPT", "Codex", "Cursor"];

export function Agents() {
  const locale = useLocale();
  return (
    <section className="bg-zinc-950 px-4 py-20 text-white sm:px-6">
      <div className="mx-auto grid max-w-6xl items-start gap-12 lg:grid-cols-2">
        <div className="flex flex-col gap-5">
          <p className="text-sm font-semibold text-indigo-300">{t("landing.agents.eyebrow", locale)}</p>
          <h2 className="text-3xl leading-tight font-bold tracking-tight text-balance sm:text-4xl">{t("landing.agents.title", locale)}</h2>
          <p className="text-pretty text-zinc-400">{t("landing.agents.body", locale)}</p>
          <div className="mt-2 flex flex-col gap-2">
            <p className="text-xs font-medium text-zinc-500">{t("landing.agents.urlLabel", locale)}</p>
            <CopyLine text={landingMcpUrl()} className="rounded-lg border border-zinc-800 bg-zinc-900 py-2.5 pr-2 pl-4 text-zinc-100" />
          </div>
          <p className="text-sm text-zinc-500">
            {t("landing.agents.clients", locale)}: <span className="text-zinc-300">{CLIENTS.join(" · ")}</span>
          </p>
        </div>
        <ul className="flex flex-col gap-4">
          {AGENT_POINTS.map(({ icon: Icon, title, body }) => (
            <li key={title} className="flex gap-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
              <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-indigo-300" />
              <div>
                <h3 className="font-semibold">{t(title, locale)}</h3>
                <p className="mt-1 text-sm text-pretty text-zinc-400">{t(body, locale)}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

const OSS_CHIPS: I18nKey[] = ["landing.oss.license", "landing.oss.free", "landing.oss.selfHost"];

export function OpenSource() {
  const locale = useLocale();
  return (
    <section className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
      <div className="grid items-center gap-10 rounded-2xl border border-zinc-200 bg-zinc-50 px-6 py-10 sm:px-10 lg:grid-cols-[1.4fr_1fr]">
        <div className="flex flex-col items-start gap-4">
          <h2 className="text-3xl font-bold tracking-tight text-balance">{t("landing.oss.title", locale)}</h2>
          <p className="max-w-xl text-pretty text-zinc-600">{t("landing.oss.body", locale)}</p>
          <ul className="flex flex-wrap gap-2">
            {OSS_CHIPS.map((chip) => (
              <li key={chip} className="rounded-full border border-zinc-200 bg-white px-3 py-1 text-sm text-zinc-700">{t(chip, locale)}</li>
            ))}
          </ul>
          <p className="text-sm text-zinc-500">{t("landing.oss.story", locale)}</p>
        </div>
        <div className="flex flex-col items-start gap-3 lg:items-end">
          <a href={LANDING_REPO_URL} className={buttonVariants({ variant: "outline", size: "lg", className: "inline-flex h-11 items-center gap-2 rounded-lg bg-white px-5 whitespace-nowrap no-underline" })}>
            <StarIcon aria-hidden="true" />
            {t("landing.oss.star", locale)}
            <ArrowUpRightIcon aria-hidden="true" />
          </a>
          <p className="text-sm text-zinc-500 lg:text-right">{t("landing.apps.title", locale)}</p>
        </div>
      </div>
    </section>
  );
}

export function ClosingCta() {
  const locale = useLocale();
  return (
    <section className="bg-indigo-600 px-4 py-16 text-white sm:px-6">
      <div className="mx-auto flex max-w-2xl flex-col items-center gap-4 text-center">
        <h2 className="text-3xl font-bold tracking-tight text-balance sm:text-4xl">{t("landing.cta.title", locale)}</h2>
        <p className="text-pretty text-indigo-100">{t("landing.cta.body", locale)}</p>
        <GuestButton className="mt-2 items-center" buttonClassName={`${PRIMARY_BUTTON} bg-white text-indigo-700 hover:bg-indigo-50`} />
      </div>
    </section>
  );
}
