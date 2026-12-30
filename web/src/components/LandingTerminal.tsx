import { t, useLocale } from "@/lib/i18n";
import { landingMcpUrl } from "./LandingCopyUrl";

/** A static picture of an agent session that connects to A1 and edits a project. */
export function Terminal() {
  const locale = useLocale();
  const project = t("landing.demo.project", locale);
  return (
    <figure aria-label={t("landing.agents.chatLabel", locale)} className="overflow-hidden rounded-xl border border-white/10 bg-[#111114] shadow-[0_40px_120px_-30px_rgba(99,102,241,0.45)]">
      <div className="flex items-center gap-2 border-b border-white/5 px-4 py-3">
        <span aria-hidden="true" className="size-3 rounded-full bg-[#ff5f57]" />
        <span aria-hidden="true" className="size-3 rounded-full bg-[#febc2e]" />
        <span aria-hidden="true" className="size-3 rounded-full bg-[#28c840]" />
        <span className="landing-mono ml-3 text-xs text-zinc-500">{t("landing.term.title", locale)}</span>
      </div>
      <pre className="landing-mono overflow-x-auto px-5 py-5 text-[0.8125rem] leading-7 whitespace-pre-wrap text-zinc-300">
        <span className="text-emerald-400">$</span> claude mcp add --transport http a1-todo {landingMcpUrl()}
        {"\n"}
        <span className="text-emerald-400">✓</span> <span className="text-zinc-500">{t("landing.term.added", locale)}</span>
        {"\n\n"}
        <span className="text-indigo-300">&gt;</span> <span className="text-white">{t("landing.agents.prompt", locale)}</span>
        {"\n\n"}
        <span className="text-indigo-400">⏺</span> a1-todo · get_tasks <span className="text-zinc-500">(project: "{project}")</span>
        {"\n"}
        <span className="text-zinc-600">  ⎿ </span>
        <span className="text-zinc-500">{t("landing.term.result", locale)}</span>
        {"\n"}
        <span className="text-indigo-400">⏺</span> a1-todo · add_tasks <span className="text-zinc-500">(3)</span>
        {"\n"}
        <span className="text-zinc-600">  ⎿ </span>
        <span className="text-zinc-500">{t("landing.demo.task1", locale)} · {t("landing.demo.due", locale)}</span>
        {"\n\n"}
        <span className="text-white">{t("landing.agents.reply", locale)}</span>
        <span aria-hidden="true" className="ml-1 inline-block h-4 w-2 translate-y-0.5 animate-pulse bg-zinc-300 motion-reduce:animate-none" />
      </pre>
    </figure>
  );
}
