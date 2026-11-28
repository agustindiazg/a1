import { useEffect, useState, type FormEvent } from "react";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Input } from "@ui-sdk/react/input";
import { CopyIcon, KeyRoundIcon, Trash2Icon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { confirm } from "@/components/ui/confirm";
import { toast } from "@/components/ui/toaster";
import { actions, useStore } from "@/lib/store";
import type { ApiToken } from "../../../shared/types.ts";

function formatDate(ts: number | null): string {
  if (!ts) return "Never used";
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function ApiTokensDialog() {
  const { tokensOpen } = useStore();
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [name, setName] = useState("");
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!tokensOpen) {
      setCreatedSecret(null);
      setName("");
      setError("");
      return;
    }
    let active = true;
    setLoading(true);
    actions
      .listApiTokens()
      .then((list) => active && setTokens(list))
      .catch((err: unknown) => active && setError(err instanceof Error ? err.message : "Couldn't load tokens"))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [tokensOpen]);

  async function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const label = name.trim();
    if (!label) return;
    setBusy(true);
    setError("");
    try {
      const res = await actions.createApiToken(label);
      setTokens((cur) => [res.token, ...cur]);
      setCreatedSecret(res.secret);
      setName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't create token");
    } finally {
      setBusy(false);
    }
  }

  async function onRevoke(token: ApiToken) {
    if (
      !(await confirm({
        title: `Revoke "${token.name}"?`,
        description: "Any CLI, Raycast script, or Shortcut using this token will stop working immediately.",
        action: "Revoke token",
        destructive: true,
      }))
    ) {
      return;
    }
    try {
      await actions.revokeApiToken(token.id);
      setTokens((cur) => cur.filter((t) => t.id !== token.id));
      toast.info(`Revoked "${token.name}"`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't revoke token");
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

  const curlSnippet = createdSecret
    ? `curl -H "Authorization: Bearer ${createdSecret}" ${location.origin}/api/state`
    : "";

  return (
    <Dialog open={tokensOpen} onOpenChange={(next) => actions.setTokensOpen(next)}>
      <DialogBackdrop />
      <DialogContent className="max-w-md">
        <div className="flex flex-col gap-1">
          <DialogTitle className="flex items-center gap-2 text-lg font-semibold">
            <KeyRoundIcon aria-hidden="true" className="size-4 text-muted-foreground" />
            API tokens
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Use Bearer tokens from your terminal, Raycast, or Apple Shortcuts.
          </DialogDescription>
        </div>

        <form onSubmit={onCreate} className="flex gap-2">
          <Input
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            placeholder="Token name (e.g. Raycast, Laptop CLI)"
            aria-label="New token name"
            maxLength={64}
            className="h-9 flex-1 text-base sm:text-sm"
          />
          <Button type="submit" size="sm" disabled={busy || !name.trim()} className="h-9">
            Create
          </Button>
        </form>

        {createdSecret && (
          <div className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-3 text-xs">
            <p className="font-medium text-foreground">Copy your new token now — it won't be shown again:</p>
            <div className="flex items-center gap-2 rounded border bg-background px-2 py-1.5 font-mono">
              <span className="min-w-0 flex-1 truncate">{createdSecret}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Copy token"
                onClick={() => void copy(createdSecret, "Token copied")}
              >
                <CopyIcon />
              </Button>
            </div>
            <button
              type="button"
              onClick={() => void copy(curlSnippet, "curl example copied")}
              className="self-start text-muted-foreground underline underline-offset-2 hover:text-foreground"
            >
              Copy curl example
            </button>
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Active tokens · {tokens.length}
          </h3>
          {loading ? (
            <p className="py-4 text-center text-xs text-muted-foreground">Loading…</p>
          ) : tokens.length === 0 ? (
            <p className="rounded-lg border border-dashed py-5 text-center text-xs text-muted-foreground">
              No API tokens yet.
            </p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {tokens.map((tok) => (
                <li key={tok.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{tok.name}</p>
                    <p className="text-xs text-muted-foreground">
                      <span className="font-mono">{tok.prefix}…</span> · {formatDate(tok.lastUsedAt)}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Revoke ${tok.name}`}
                    className="text-muted-foreground hover:text-destructive"
                    onClick={() => void onRevoke(tok)}
                  >
                    <Trash2Icon />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="flex justify-end">
          <DialogClose className={buttonVariants({ variant: "outline" })}>Done</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}
