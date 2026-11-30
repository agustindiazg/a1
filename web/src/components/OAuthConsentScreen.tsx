import { useEffect, useState } from "react";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { ShieldCheckIcon, ExternalLinkIcon, AlertCircleIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { t, tf, useLocale, type I18nKey } from "@/lib/i18n";
import { actions, useStore } from "@/lib/store";
import { TOKEN_SCOPES, type OAuthAuthorizePreview, type TokenScope } from "../../../shared/types.ts";

const SCOPE_LABELS: Record<TokenScope, { label: I18nKey; desc: I18nKey }> = {
  read: { label: "oauth.scope.read", desc: "oauth.scope.readDesc" },
  "tasks:write": { label: "oauth.scope.tasks:write", desc: "oauth.scope.tasks:writeDesc" },
  "lists:write": { label: "oauth.scope.lists:write", desc: "oauth.scope.lists:writeDesc" },
  sharing: { label: "oauth.scope.sharing", desc: "oauth.scope.sharingDesc" },
};

/** OAuth 2.1 consent screen mounted at /oauth/authorize. */
export function OAuthConsentScreen() {
  const locale = useLocale();
  const { user, lists } = useStore();
  const [preview, setPreview] = useState<OAuthAuthorizePreview | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const [selectedScopes, setSelectedScopes] = useState<Set<TokenScope>>(new Set(["read", "tasks:write"]));
  const [listMode, setListMode] = useState<"all" | "selected">("all");
  const [selectedListIds, setSelectedListIds] = useState<Set<number>>(new Set());

  const params = new URLSearchParams(location.search);
  const codeChallenge = params.get("code_challenge") ?? "";
  const codeChallengeMethod = params.get("code_challenge_method") ?? "";

  useEffect(() => {
    let active = true;
    actions
      .previewOAuthAuthorize(location.search)
      .then((data) => {
        if (!active) return;
        setPreview(data);
        setSelectedScopes(new Set<TokenScope>(["read", ...data.requestedScopes]));
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : t("oauth.invalidTitle"));
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, []);

  const allLists = [...lists.values()];
  const listSelectionInvalid = listMode === "selected" && selectedListIds.size === 0;

  function setScopeChecked(scope: TokenScope, checked: boolean) {
    if (scope === "read") return;
    setSelectedScopes((cur) => {
      const next = new Set(cur);
      if (checked) next.add(scope);
      else next.delete(scope);
      return next;
    });
  }

  function setListChecked(id: number, checked: boolean) {
    setSelectedListIds((cur) => {
      const next = new Set(cur);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function onAllow() {
    if (!preview || listSelectionInvalid) return;
    setSubmitting(true);
    setError("");
    try {
      const { redirectTo } = await actions.approveOAuthAuthorize({
        clientId: preview.clientId,
        redirectUri: preview.redirectUri,
        codeChallenge,
        codeChallengeMethod: codeChallengeMethod === "S256" ? "S256" : "S256",
        scopes: TOKEN_SCOPES.filter((s) => selectedScopes.has(s)),
        allowedListIds: listMode === "selected" ? [...selectedListIds] : null,
        resource: preview.resource,
        state: preview.state,
      });
      location.assign(redirectTo);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("common.saveError"));
      setSubmitting(false);
    }
  }

  function onDeny() {
    if (!preview) {
      actions.selectView("lists");
      return;
    }
    const dest = new URL(preview.redirectUri);
    dest.searchParams.set("error", "access_denied");
    dest.searchParams.set("error_description", "The user denied the authorization request");
    if (preview.state) dest.searchParams.set("state", preview.state);
    location.assign(dest.toString());
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-[var(--app-bg)] p-4">
      <Card className="w-full max-w-md shadow-sm">
        {loading ? (
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            {t("common.loading", locale)}
          </CardContent>
        ) : !preview ? (
          <>
            <CardHeader>
              <div className="flex items-center gap-2 text-destructive">
                <AlertCircleIcon className="size-5 shrink-0" />
                <CardTitle className="text-base">{t("oauth.invalidTitle", locale)}</CardTitle>
              </div>
              <CardDescription>{error}</CardDescription>
            </CardHeader>
            <CardFooter>
              <Button type="button" variant="outline" onClick={() => actions.selectView("lists")} className="w-full">
                {t("oauth.backToApp", locale)}
              </Button>
            </CardFooter>
          </>
        ) : (
          <>
            <CardHeader className="gap-1.5">
              <div className="flex items-center gap-2">
                <ShieldCheckIcon className="size-5 text-primary" />
                <CardTitle className="text-lg">{tf("oauth.title", { name: preview.clientName }, locale)}</CardTitle>
              </div>
              <CardDescription className="text-sm">
                <span className="font-medium text-foreground">{preview.clientName}</span>{" "}
                {tf("oauth.subtitle", { username: user?.username ?? "" }, locale)}
              </CardDescription>
              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-muted-foreground">
                <Badge variant="outline" className="font-mono text-[11px]">
                  {tf("oauth.redirectNote", { host: preview.redirectHost }, locale)}
                </Badge>
                {preview.clientUri && (
                  <a
                    href={preview.clientUri}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground"
                  >
                    {new URL(preview.clientUri).hostname}
                    <ExternalLinkIcon className="size-3" />
                  </a>
                )}
              </div>
            </CardHeader>

            <CardContent className="flex flex-col gap-5">
              <div className="flex flex-col gap-2">
                <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  {t("oauth.permissions", locale)}
                </p>
                <div className="divide-y rounded-lg border">
                  {TOKEN_SCOPES.map((scope) => {
                    const checked = selectedScopes.has(scope);
                    const locked = scope === "read";
                    const meta = SCOPE_LABELS[scope];
                    return (
                      <label
                        key={scope}
                        className="flex cursor-pointer items-start gap-3 px-3 py-2.5 text-sm has-disabled:cursor-default has-disabled:opacity-75"
                      >
                        <Checkbox
                          checked={checked}
                          disabled={locked}
                          onCheckedChange={(value) => setScopeChecked(scope, value === true)}
                          className="mt-0.5 size-4 shrink-0 rounded-[0.25rem]"
                        >
                          <CheckboxIndicator />
                        </Checkbox>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-medium">{t(meta.label, locale)}</span>
                            <Badge variant="secondary" className="font-mono text-[10px]">
                              {scope}
                            </Badge>
                          </div>
                          <p className="text-xs text-muted-foreground">{t(meta.desc, locale)}</p>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {allLists.length > 0 && (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                      {t("tokens.listsAccessLabel", locale)}
                    </p>
                    <SegmentedControl value={listMode} onValueChange={(v) => v && setListMode(v as "all" | "selected")}>
                      <SegmentedControlIndicator />
                      <SegmentedControlItem value="all">{t("tokens.listsAll", locale)}</SegmentedControlItem>
                      <SegmentedControlItem value="selected">{t("tokens.listsSelected", locale)}</SegmentedControlItem>
                    </SegmentedControl>
                  </div>
                  {listMode === "selected" && (
                    <div className="flex flex-col gap-1.5">
                      <p className="text-xs text-muted-foreground">{t("tokens.listsSelectHint", locale)}</p>
                      <div className="max-h-40 divide-y overflow-y-auto rounded-lg border">
                        {allLists.map((l) => (
                          <label key={l.id} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm">
                            <Checkbox
                              checked={selectedListIds.has(l.id)}
                              onCheckedChange={(value) => setListChecked(l.id, value === true)}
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
                </div>
              )}

              {error && (
                <p role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              )}
            </CardContent>

            <CardFooter className="flex gap-2">
              <Button type="button" variant="outline" onClick={onDeny} disabled={submitting} className="flex-1">
                {t("oauth.deny", locale)}
              </Button>
              <Button
                type="button"
                onClick={() => void onAllow()}
                disabled={submitting || listSelectionInvalid}
                className="flex-1"
              >
                {submitting ? t("oauth.allowing", locale) : t("oauth.allow", locale)}
              </Button>
            </CardFooter>
          </>
        )}
      </Card>
    </div>
  );
}
