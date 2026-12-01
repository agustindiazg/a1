import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { CopyIcon, Trash2Icon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/components/ui/toaster";
import { t, tf, useLocale, type I18nKey } from "@/lib/i18n";
import { actions, useStore } from "@/lib/store";
import { TOKEN_SCOPE_PRESETS, type ApiToken, type TokenScopePreset } from "../../../shared/types.ts";

type ExpiryChoice = "30" | "90" | "never";

const PRESETS: { value: TokenScopePreset; label: I18nKey; desc: I18nKey }[] = [
  { value: "read", label: "tokens.preset.read", desc: "tokens.preset.readDesc" },
  { value: "tasks", label: "tokens.preset.tasks", desc: "tokens.preset.tasksDesc" },
  { value: "full", label: "tokens.preset.full", desc: "tokens.preset.fullDesc" },
];

const EXPIRIES: { value: ExpiryChoice; label: I18nKey; days: number | null }[] = [
  { value: "30", label: "tokens.expiry.30", days: 30 },
  { value: "90", label: "tokens.expiry.90", days: 90 },
  { value: "never", label: "tokens.expiry.never", days: null },
];

/** Settings › API tokens: create scoped/expiring/project-restricted Bearer tokens, copy (once) and revoke. */
export function ApiTokensSection() {
  const locale = useLocale();
  const { projects } = useStore();
  const headingId = useId();
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [name, setName] = useState("");
  const [preset, setPreset] = useState<TokenScopePreset>("tasks");
  const [expiry, setExpiry] = useState<ExpiryChoice>("90");
  const [projectMode, setProjectMode] = useState<"all" | "selected">("all");
  const [selectedProjectIds, setSelectedProjectIds] = useState<Set<number>>(new Set());
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const secretBox = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    actions
      .listApiTokens()
      .then((project) => active && setTokens(project))
      .catch(() => active && setError(t("tokens.loadError")))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, []);

  const allProjects = [...projects.values()];
  const projectSelectionInvalid = projectMode === "selected" && selectedProjectIds.size === 0;

  function setProjectChecked(id: number, checked: boolean) {
    setSelectedProjectIds((cur) => {
      const next = new Set(cur);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const label = name.trim();
    if (!label || projectSelectionInvalid) return;
    setBusy(true);
    setError("");
    const expiresInDays = EXPIRIES.find((e) => e.value === expiry)?.days ?? null;
    const allowedProjectIds = projectMode === "selected" ? [...selectedProjectIds] : null;
    try {
      const res = await actions.createApiToken(label, {
        scopes: [...TOKEN_SCOPE_PRESETS[preset]],
        expiresInDays,
        allowedProjectIds,
      });
      setTokens((cur) => [res.token, ...cur]);
      setCreatedSecret(res.secret);
      setName("");
      setProjectMode("all");
      setSelectedProjectIds(new Set());
      setAnnouncement(tf("tokens.created", { name: res.token.name }));
      // The secret is shown once: put focus on it so it's read out and easy to copy.
      requestAnimationFrame(() => secretBox.current?.focus());
    } catch {
      setError(t("tokens.createError"));
    } finally {
      setBusy(false);
    }
  }

  async function onRevoke(token: ApiToken, button: HTMLElement) {
    if (
      !(await confirm({
        title: tf("tokens.revokeTitle", { name: token.name }),
        description: t("tokens.revokeBody"),
        action: t("tokens.revokeAction"),
        destructive: true,
      }))
    ) {
      return;
    }
    const row = button.closest("li");
    const neighbor = [row?.nextElementSibling, row?.previousElementSibling]
      .map((li) => li?.querySelector<HTMLElement>("button[data-revoke]"))
      .find(Boolean);
    try {
      await actions.revokeApiToken(token.id);
      setTokens((cur) => cur.filter((tk) => tk.id !== token.id));
      toast.info(tf("tokens.revoked", { name: token.name }));
      (neighbor ?? nameInput.current)?.focus();
    } catch {
      setError(t("tokens.revokeError"));
    }
  }

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(label);
    } catch {
      toast.info(text);
    }
  }

  const mcpUrl = `${location.origin}/mcp`;

  const curlSnippet = createdSecret
    ? `curl -H "Authorization: Bearer ${createdSecret}" ${location.origin}/api/state`
    : "";

  const claudeCodeSnippet = createdSecret
    ? `claude mcp add --transport http a1-todo ${mcpUrl} --header "Authorization: Bearer ${createdSecret}"`
    : "";

  const mcpSnippet = createdSecret
    ? JSON.stringify(
        {
          mcpServers: {
            "a1-todo": {
              type: "http",
              url: mcpUrl,
              headers: { Authorization: `Bearer ${createdSecret}` },
            },
          },
        },
        null,
        2,
      )
    : "";

  const mcpReadonlySnippet = createdSecret
    ? JSON.stringify(
        {
          mcpServers: {
            "a1-todo-readonly": {
              type: "http",
              url: `${location.origin}/mcp/readonly`,
              headers: { Authorization: `Bearer ${createdSecret}` },
            },
          },
        },
        null,
        2,
      )
    : "";

  const formatDate = (ts: number) =>
    new Date(ts).toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric" });

  const formatProjectRestriction = (ids: number[] | null) => {
    if (!ids || ids.length === 0) return null;
    const names = ids
      .map((id) => projects.get(id)?.name)
      .filter((n): n is string => Boolean(n));
    const countLabel =
      ids.length === 1 ? t("tokens.projectsBadgeOne", locale) : tf("tokens.projectsBadgeMany", { n: ids.length }, locale);
    return names.length > 0 ? `${countLabel}: ${names.slice(0, 2).join(", ")}${names.length > 2 ? "…" : ""}` : countLabel;
  };

  const selectedPreset = PRESETS.find((p) => p.value === preset)!;
  const now = Date.now();

  return (
    <div className="flex flex-col gap-5">
      <form onSubmit={onCreate} className="flex flex-col gap-4">
        <Field>
          <FieldLabel className="text-sm font-medium">{t("tokens.nameLabel", locale)}</FieldLabel>
          <Input
            ref={nameInput}
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            placeholder={t("tokens.namePlaceholder", locale)}
            maxLength={64}
            className="h-9 text-base sm:text-sm"
          />
        </Field>

        <Field className="flex flex-col gap-2">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <FieldLabel className="text-sm font-medium">{t("tokens.accessLabel", locale)}</FieldLabel>
            <SegmentedControl value={preset} onValueChange={(v) => v && setPreset(v as TokenScopePreset)}>
              <SegmentedControlIndicator />
              {PRESETS.map((p) => (
                <SegmentedControlItem key={p.value} value={p.value}>
                  {t(p.label, locale)}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>
          <FieldDescription className="text-xs text-muted-foreground">
            {t(selectedPreset.desc, locale)}
          </FieldDescription>
        </Field>

        {allProjects.length > 0 && (
          <Field className="flex flex-col gap-2">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <FieldLabel className="text-sm font-medium">{t("tokens.projectsAccessLabel", locale)}</FieldLabel>
              <SegmentedControl value={projectMode} onValueChange={(v) => v && setProjectMode(v as "all" | "selected")}>
                <SegmentedControlIndicator />
                <SegmentedControlItem value="all">{t("tokens.projectsAll", locale)}</SegmentedControlItem>
                <SegmentedControlItem value="selected">{t("tokens.projectsSelected", locale)}</SegmentedControlItem>
              </SegmentedControl>
            </div>
            {projectMode === "selected" && (
              <div className="flex flex-col gap-1.5">
                <FieldDescription className="text-xs text-muted-foreground">
                  {t("tokens.projectsSelectHint", locale)}
                </FieldDescription>
                <div className="max-h-36 divide-y overflow-y-auto rounded-lg border">
                  {allProjects.map((l) => (
                    <label key={l.id} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm">
                      <Checkbox
                        checked={selectedProjectIds.has(l.id)}
                        onCheckedChange={(value) => setProjectChecked(l.id, value === true)}
                        className="size-4 shrink-0 rounded-[0.25rem]"
                      >
                        <CheckboxIndicator />
                      </Checkbox>
                      <span className="truncate">
                        {l.icon ? `${l.icon} ` : ""}
                        {l.name}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </Field>
        )}

        <Field className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <FieldLabel className="text-sm font-medium">{t("tokens.expiryLabel", locale)}</FieldLabel>
          <SegmentedControl value={expiry} onValueChange={(v) => v && setExpiry(v as ExpiryChoice)}>
            <SegmentedControlIndicator />
            {EXPIRIES.map((e) => (
              <SegmentedControlItem key={e.value} value={e.value}>
                {t(e.label, locale)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </Field>

        <div>
          <Button
            type="submit"
            disabled={busy || !name.trim() || projectSelectionInvalid}
            focusableWhenDisabled
            className="h-9"
          >
            {t("tokens.create", locale)}
          </Button>
        </div>
      </form>

      {createdSecret && (
        <div
          ref={secretBox}
          tabIndex={-1}
          className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-3 text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
        >
          <p className="font-medium text-foreground">{t("tokens.copyNow", locale)}</p>
          <div className="flex items-center gap-2 rounded border bg-background px-2 py-1.5 font-mono">
            <span className="min-w-0 flex-1 truncate">{createdSecret}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("tokens.copy", locale)}
              onClick={() => void copy(createdSecret, t("tokens.copied"))}
            >
              <CopyIcon />
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <button
              type="button"
              onClick={() => void copy(claudeCodeSnippet, t("tokens.claudeCodeCopied"))}
              className="rounded-sm text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
            >
              {t("tokens.copyClaudeCode", locale)}
            </button>
            <button
              type="button"
              onClick={() => void copy(mcpSnippet, t("tokens.mcpCopied"))}
              className="rounded-sm text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
            >
              {t("tokens.copyMcp", locale)}
            </button>
            <button
              type="button"
              onClick={() => void copy(mcpReadonlySnippet, t("tokens.mcpReadonlyCopied"))}
              className="rounded-sm text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
            >
              {t("tokens.copyMcpReadonly", locale)}
            </button>
            <button
              type="button"
              onClick={() => void copy(curlSnippet, t("tokens.curlCopied"))}
              className="rounded-sm text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring"
            >
              {t("tokens.copyCurl", locale)}
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>

      <section className="flex flex-col gap-2" aria-labelledby={headingId}>
        <h3 id={headingId} className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {tf("tokens.active", { n: tokens.length }, locale)}
        </h3>
        {loading ? (
          <p className="py-4 text-center text-xs text-muted-foreground">{t("common.loading", locale)}</p>
        ) : tokens.length === 0 ? (
          <p className="rounded-lg border border-dashed py-5 text-center text-xs text-muted-foreground">
            {t("tokens.none", locale)}
          </p>
        ) : (
          <ul className="divide-y rounded-lg border" aria-labelledby={headingId}>
            {tokens.map((tok) => {
              const expired = tok.expiresAt !== null && tok.expiresAt <= now;
              const projectLabel = formatProjectRestriction(tok.allowedProjectIds);
              return (
                <li key={tok.id} className="flex items-start gap-3 px-3 py-2.5 text-sm">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate font-medium">{tok.name}</p>
                      {expired && (
                        <Badge variant="outline" className="border-destructive/40 text-destructive">
                          {t("tokens.expiredBadge", locale)}
                        </Badge>
                      )}
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      <span className="font-mono">{tok.prefix}…</span> ·{" "}
                      {tok.lastUsedAt
                        ? tf("tokens.lastUsed", { date: formatDate(tok.lastUsedAt) }, locale)
                        : t("tokens.neverUsed", locale)}{" "}
                      ·{" "}
                      {tok.expiresAt === null
                        ? t("tokens.neverExpires", locale)
                        : expired
                          ? tf("tokens.expiredOn", { date: formatDate(tok.expiresAt) }, locale)
                          : tf("tokens.expiresOn", { date: formatDate(tok.expiresAt) }, locale)}
                    </p>
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {tok.scopes.map((scope) => (
                        <Badge key={scope} variant="secondary" className="font-mono text-[11px]">
                          {scope}
                        </Badge>
                      ))}
                      {projectLabel && (
                        <Badge variant="outline" className="text-[11px]">
                          {projectLabel}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    data-revoke
                    aria-label={tf("tokens.revoke", { name: tok.name }, locale)}
                    className="shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={(event) => void onRevoke(tok, event.currentTarget)}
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
