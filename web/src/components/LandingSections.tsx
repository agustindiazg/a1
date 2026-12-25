import {
  ArrowUpRightIcon,
  ClockIcon,
  KeyboardIcon,
  LaptopIcon,
  Link2Icon,
  LockIcon,
  NotebookTextIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  SparklesIcon,
  TabletIcon,
  WifiOffIcon,
  type LucideIcon,
} from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { t, useLocale, type I18nKey } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { GuestButton, LANDING_REPO_URL, PILL_BUTTON } from "./LandingGuestButton";
import { LandingMascot } from "./LandingMascot";

const INK = "border-2 border-[#2a1060] shadow-[5px_5px_0_#2a1060]";

const STEPS: { title: I18nKey; body: I18nKey; tone: string; tilt: string }[] = [
  { title: "landing.steps.make", body: "landing.steps.makeBody", tone: "bg-[#ff8a7a]", tilt: "-rotate-1" },
  { title: "landing.steps.share", body: "landing.steps.shareBody", tone: "bg-[#ffe27a]", tilt: "rotate-1" },
  { title: "landing.steps.agent", body: "landing.steps.agentBody", tone: "bg-[#5ee0b4]", tilt: "-rotate-1" },
];

export function Steps() {
  const locale = useLocale();
  return (
    <section className="mx-auto max-w-6xl px-4 pt-8 pb-20 sm:px-6">
      <h2 className="landing-display text-center text-3xl font-black tracking-tight sm:text-5xl">{t("landing.steps.title", locale)}</h2>
      <ol className="mt-12 grid gap-6 md:grid-cols-3">
        {STEPS.map((step, index) => (
          <li key={step.title} className={cn("flex flex-col gap-3 rounded-3xl bg-white p-6", INK, step.tilt)}>
            <span className={cn("landing-display flex size-12 items-center justify-center rounded-2xl text-2xl font-black", step.tone)}>{index + 1}</span>
            <h3 className="landing-display text-xl font-black">{t(step.title, locale)}</h3>
            <p className="text-pretty text-[#5b4a8a]">{t(step.body, locale)}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}

const FEATURES: { icon: LucideIcon; title: I18nKey; body: I18nKey; tag: I18nKey; tone: string }[] = [
  { icon: RefreshCwIcon, title: "landing.features.live", body: "landing.features.liveBody", tag: "landing.features.liveTag", tone: "bg-[#efe8ff]" },
  { icon: WifiOffIcon, title: "landing.features.offline", body: "landing.features.offlineBody", tag: "landing.features.offlineTag", tone: "bg-[#ffe9e5]" },
  { icon: Link2Icon, title: "landing.features.share", body: "landing.features.shareBody", tag: "landing.features.shareTag", tone: "bg-[#fff6cf]" },
  { icon: NotebookTextIcon, title: "landing.features.notes", body: "landing.features.notesBody", tag: "landing.features.notesTag", tone: "bg-[#dcf8ee]" },
  { icon: SparklesIcon, title: "landing.features.capture", body: "landing.features.captureBody", tag: "landing.features.captureTag", tone: "bg-[#f6e5ff]" },
  { icon: KeyboardIcon, title: "landing.features.keyboard", body: "landing.features.keyboardBody", tag: "landing.features.keyboardTag", tone: "bg-[#e2ecff]" },
];

export function Features() {
  const locale = useLocale();
  return (
    <section className="mx-auto max-w-6xl px-4 pb-20 sm:px-6">
      <h2 className="landing-display text-3xl font-black tracking-tight text-balance sm:text-5xl">{t("landing.features.title", locale)}</h2>
      <ul className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {FEATURES.map(({ icon: Icon, title, body, tag, tone }) => (
          <li key={title} className={cn("flex flex-col gap-3 rounded-3xl p-6", tone)}>
            <span aria-hidden="true" className="flex size-11 items-center justify-center rounded-2xl bg-white text-[#5a3fd6] shadow-[0_3px_0_#d8ccff]">
              <Icon className="size-5" />
            </span>
            <h3 className="landing-display text-lg font-black">{t(title, locale)}</h3>
            <p className="flex-1 text-sm text-pretty text-[#5b4a8a]">{t(body, locale)}</p>
            <span className="landing-display w-fit rounded-full bg-white px-3 py-1 text-xs font-extrabold text-[#2a1060]">{t(tag, locale)}</span>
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

export function Agents() {
  const locale = useLocale();
  return (
    <section className="px-4 pb-20 sm:px-6">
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
        <div className="relative pt-8 lg:pt-0">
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
    <figure aria-label={t("landing.agents.chatLabel", locale)} className="flex flex-col gap-3 rounded-3xl bg-white p-5 text-[#2a1060] shadow-[0_24px_60px_rgba(0,0,0,0.35)]">
      <p className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-[#7b5cff] px-4 py-2.5 text-sm text-white">{t("landing.agents.prompt", locale)}</p>
      <div className="mr-auto flex max-w-[90%] flex-col gap-2 rounded-2xl rounded-bl-md bg-[#f3efff] px-4 py-3 text-sm">
        <code className="w-fit rounded-md bg-white px-2 py-1 font-mono text-xs text-[#5a3fd6]">a1 · add_tasks</code>
        <p>{t("landing.agents.reply", locale)}</p>
      </div>
    </figure>
  );
}

const OSS_CHIPS: I18nKey[] = ["landing.oss.license", "landing.oss.free", "landing.oss.selfHost"];

export function OpenSource() {
  const locale = useLocale();
  return (
    <section className="px-4 pb-20 sm:px-6">
      <div className="mx-auto grid max-w-6xl items-center gap-10 rounded-[2rem] bg-gradient-to-br from-[#ff8a7a] via-[#c86bfa] to-[#7b5cff] px-6 py-12 text-white sm:px-10 lg:grid-cols-[1.3fr_1fr]">
        <div className="flex flex-col items-start gap-5">
          <h2 className="landing-display text-4xl leading-tight font-black tracking-tight text-balance sm:text-5xl">{t("landing.oss.title", locale)}</h2>
          <p className="max-w-xl text-lg text-pretty text-white/90">{t("landing.oss.body", locale)}</p>
          <ul className="flex flex-wrap gap-2">
            {OSS_CHIPS.map((chip) => (
              <li key={chip} className="landing-display rounded-full bg-white/20 px-3 py-1 text-sm font-extrabold ring-1 ring-white/40">
                {t(chip, locale)}
              </li>
            ))}
          </ul>
          <a href={LANDING_REPO_URL} className={buttonVariants({ variant: "outline", size: "lg", className: `${PILL_BUTTON} inline-flex items-center justify-center gap-2 whitespace-nowrap border-white bg-white text-[#2a1060] no-underline shadow-[0_5px_0_rgba(42,16,96,0.35)] hover:bg-white/90` })}>
            {t("landing.oss.star", locale)}
            <ArrowUpRightIcon aria-hidden="true" />
          </a>
          <p className="text-sm text-white/85">{t("landing.oss.story", locale)}</p>
        </div>
        <AppsSoon />
      </div>
    </section>
  );
}

function AppsSoon() {
  const locale = useLocale();
  return (
    <div className={cn("flex rotate-2 flex-col items-start gap-3 rounded-3xl bg-white p-6 text-[#2a1060]", INK)}>
      <div aria-hidden="true" className="flex gap-2 text-[#5a3fd6]">
        <LaptopIcon className="size-6" />
        <SmartphoneIcon className="size-6" />
        <TabletIcon className="size-6" />
      </div>
      <h3 className="landing-display text-2xl leading-tight font-black">{t("landing.apps.title", locale)}</h3>
      <p className="text-sm text-pretty text-[#5b4a8a]">{t("landing.apps.body", locale)}</p>
      <span className="landing-display rounded-full bg-[#ffe27a] px-3 py-1 text-sm font-extrabold">{t("landing.apps.soon", locale)}</span>
    </div>
  );
}

export function ClosingCta() {
  const locale = useLocale();
  return (
    <section className="relative overflow-hidden bg-[#3b1fa8] px-4 py-20 text-white sm:px-6">
      <div aria-hidden="true" className="pointer-events-none absolute -top-24 left-1/4 size-[26rem] rounded-full bg-[#c86bfa] opacity-50 blur-3xl" />
      <div className="relative mx-auto flex max-w-2xl flex-col items-center gap-5 text-center">
        <LandingMascot id="cta" className="size-24 -rotate-6" />
        <h2 className="landing-display text-4xl leading-tight font-black tracking-tight text-balance sm:text-5xl">{t("landing.cta.title", locale)}</h2>
        <p className="text-lg text-pretty text-white/85">{t("landing.cta.body", locale)}</p>
        <GuestButton className="items-center" />
      </div>
    </section>
  );
}
