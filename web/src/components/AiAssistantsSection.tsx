import { useEffect, useId, useState } from "react";
import { CopyIcon, EyeIcon, SparklesIcon, TerminalIcon, Trash2Icon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/components/ui/toaster";
import { t, tf, useLocale } from "@/lib/i18n";
import { actions, useStore } from "@/lib/store";
import type { OAuthAppGrant } from "../../../shared/types.ts";

/** Settings › AI assistants: remote MCP URLs, clear step-by-step setup, and OAuth connected apps. */
export function AiAssistantsSection() {
  const locale = useLocale();
  const { lists } = useStore();
  const appsHeadingId = useId();
  const [oauthApps, setOauthApps] = useState<OAuthAppGrant[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    actions
      .listOAuthApps()
      .then((list) => active && setOauthApps(list))
      .catch(() => active && setError(t("tokens.loadError")))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, []);

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(label);
    } catch {
      toast.info(text);
    }
  }

  async function onDisconnectApp(app: OAuthAppGrant) {
    if (
      !(await confirm({
        title: tf("tokens.disconnectTitle", { name: app.clientName }),
        description: t("tokens.disconnectBody"),
        action: t("tokens.disconnectAction"),
        destructive: true,
      }))
    ) {
      return;
    }
    try {
      await actions.revokeOAuthApp(app.familyId);
      setOauthApps((cur) => cur.filter((a) => a.familyId !== app.familyId));
      toast.info(tf("tokens.disconnected", { name: app.clientName }));
    } catch {
      setError(t("tokens.disconnectError"));
    }
  }

  const mcpUrl = `${location.origin}/mcp`;
  const readonlyUrl = `${location.origin}/mcp/readonly`;
  const claudeCodeOAuthCmd = `claude mcp add --transport http a1-todo ${mcpUrl}`;

  const formatDate = (ts: number) =>
    new Date(ts).toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" });

  const formatListRestriction = (ids: number[] | null) => {
    if (!ids || ids.length === 0) return null;
    const names = ids
      .map((id) => lists.get(id)?.name)
      .filter((n): n is string => Boolean(n));
    const countLabel =
      ids.length === 1 ? t("tokens.listsBadgeOne", locale) : tf("tokens.listsBadgeMany", { n: ids.length }, locale);
    return names.length > 0 ? `${countLabel}: ${names.slice(0, 2).join(", ")}${names.length > 2 ? "…" : ""}` : countLabel;
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3.5 text-xs">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <SparklesIcon className="size-4 text-primary" />
            <span>{t("ai.urlLabel", locale)}</span>
          </div>
          <p className="leading-relaxed text-muted-foreground">{t("ai.urlNote", locale)}</p>
        </div>

        <div className="flex items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 font-mono text-xs">
          <span className="min-w-0 flex-1 truncate select-all">{mcpUrl}</span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
            onClick={() => void copy(mcpUrl, t("tokens.mcpUrlCopied"))}
          >
            <CopyIcon className="size-3.5" />
            {t("tokens.copyMcpUrl", locale)}
          </Button>
        </div>

        <div className="flex flex-col gap-1.5 pt-1">
          <p className="font-medium text-foreground">{t("ai.howToTitle", locale)}</p>
          <ol className="list-decimal space-y-1 pl-4 text-muted-foreground">
            <li>{t("ai.step1", locale)}</li>
            <li>{t("ai.step2", locale)}</li>
            <li>{t("ai.step3", locale)}</li>
          </ol>
        </div>

        <div className="flex flex-col gap-1.5 border-t pt-2.5">
          <span className="flex items-center gap-1.5 font-medium text-foreground">
            <TerminalIcon className="size-3.5 text-muted-foreground" />
            {t("ai.claudeCodeLabel", locale)}
          </span>
          <div className="flex items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 font-mono text-[11px]">
            <span className="min-w-0 flex-1 truncate select-all">{claudeCodeOAuthCmd}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("tokens.copyClaudeCode", locale)}
              onClick={() => void copy(claudeCodeOAuthCmd, t("tokens.claudeCodeCopied"))}
            >
              <CopyIcon />
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-muted-foreground">
          <button
            type="button"
            onClick={() => void copy(readonlyUrl, t("ai.readonlyUrlCopied"))}
            className="inline-flex items-center gap-1.5 rounded-sm underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
          >
            <EyeIcon className="size-3.5" />
            {t("ai.readonlyUrlLabel", locale)}
          </button>
          <span>
            {t("ai.manualFallback", locale)}{" "}
            <button
              type="button"
              onClick={() => actions.openSettings("tokens")}
              className="rounded-sm font-medium text-foreground underline underline-offset-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
            >
              {t("ai.goToTokens", locale)}
            </button>
          </span>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <section className="flex flex-col gap-2" aria-labelledby={appsHeadingId}>
        <h3 id={appsHeadingId} className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {tf("tokens.connectedApps", { n: oauthApps.length }, locale)}
        </h3>
        {loading ? (
          <p className="py-3 text-center text-xs text-muted-foreground">{t("common.loading", locale)}</p>
        ) : oauthApps.length === 0 ? (
          <p className="rounded-lg border border-dashed py-4 text-center text-xs text-muted-foreground">
            {t("tokens.noConnectedApps", locale)}
          </p>
        ) : (
          <ul className="divide-y rounded-lg border" aria-labelledby={appsHeadingId}>
            {oauthApps.map((app) => {
              const listLabel = formatListRestriction(app.allowedListIds);
              return (
                <li key={app.familyId} className="flex items-start gap-3 px-3 py-2.5 text-sm">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <p className="truncate font-medium">{app.clientName}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {app.lastUsedAt
                        ? tf("tokens.lastUsed", { date: formatDate(app.lastUsedAt) }, locale)
                        : t("tokens.neverUsed", locale)}{" "}
                      · {tf("tokens.expiresOn", { date: formatDate(app.expiresAt) }, locale)}
                    </p>
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {app.scopes.map((scope) => (
                        <Badge key={scope} variant="secondary" className="font-mono text-[11px]">
                          {scope}
                        </Badge>
                      ))}
                      {listLabel && (
                        <Badge variant="outline" className="text-[11px]">
                          {listLabel}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={tf("tokens.disconnectTitle", { name: app.clientName }, locale)}
                    className="shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={() => void onDisconnectApp(app)}
                  >
                    <Trash2Icon />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
