import { useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { t, useLocale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** The MCP server address of this A1, the one agents connect to. */
export function landingMcpUrl() {
  return `${location.origin}/mcp`;
}

/** A line of text with a Copy button, for the MCP address or a command. */
export function CopyLine({ text, className, prefix }: { text: string; className?: string; prefix?: string }) {
  const locale = useLocale();
  const [copied, setCopied] = useState(false);

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className={cn("flex min-w-0 items-center gap-3 font-mono text-sm", className)}>
      {prefix && <span aria-hidden="true" className="shrink-0 opacity-60">{prefix}</span>}
      <span className="min-w-0 flex-1 truncate select-all">{text}</span>
      <button type="button" className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold opacity-80 hover:opacity-100" onClick={() => void onCopy()}>
        {copied ? <CheckIcon aria-hidden="true" className="size-3.5" /> : <CopyIcon aria-hidden="true" className="size-3.5" />}
        {copied ? t("landing.copied", locale) : t("landing.copy", locale)}
      </button>
    </div>
  );
}
