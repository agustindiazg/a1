import { t, useLocale } from "@/lib/i18n";
import { landingMcpUrl } from "./LandingCopyUrl";

/** A static picture of an agent session that connects to A1 and edits a project. */
export function Terminal() {
  const locale = useLocale();
  const project = t("landing.demo.project", locale);
  return (
    <figure aria-label={t("landing.agents.chatLabel", locale)} className="overflow-hidden rounded-lg border border-white/10 bg-[#121316]">
      <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
        <span className="landing-mono text-xs text-[#a1a1aa]">{t("landing.term.title", locale)}</span>
      </div>
      <pre className="landing-mono overflow-x-auto p-6 text-sm leading-6 whitespace-pre-wrap text-[#d4d4d8]">
        <span className="text-[#30d158]">$</span> claude mcp add --transport http a1-todo {landingMcpUrl()}
        {"\n"}
        <span className="text-[#30d158]">✓</span> <span className="text-[#a1a1aa]">{t("landing.term.added", locale)}</span>
        {"\n\n"}
        <span className="text-[#0a84ff]">&gt;</span> <span className="text-white">{t("landing.agents.prompt", locale)}</span>
        {"\n\n"}
        <span className="text-[#0a84ff]">⏺</span> a1-todo · get_tasks <span className="text-[#a1a1aa]">(project: "{project}")</span>
        {"\n"}
        <span className="text-[#71717a]">  ⎿ </span>
        <span className="text-[#a1a1aa]">{t("landing.term.result", locale)}</span>
        {"\n"}
        <span className="text-[#0a84ff]">⏺</span> a1-todo · add_tasks <span className="text-[#a1a1aa]">(3)</span>
        {"\n"}
        <span className="text-[#71717a]">  ⎿ </span>
        <span className="text-[#a1a1aa]">{t("landing.demo.task1", locale)} · {t("landing.demo.due", locale)}</span>
        {"\n\n"}
        <span className="text-white">{t("landing.agents.reply", locale)}</span>
        <span aria-hidden="true" className="ml-1 inline-block h-4 w-2 translate-y-1 animate-pulse bg-[#d4d4d8] motion-reduce:animate-none" />
      </pre>
    </figure>
  );
}
