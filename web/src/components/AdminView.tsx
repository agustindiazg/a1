import { useEffect, useState } from "react";
import type { AdminSummary, AdminUser } from "../../../shared/types.ts";
import { api, ApiRequestError } from "@/lib/api";
import { useLocale } from "@/lib/i18n";
import { actions, useStore } from "@/lib/store";
import { Button } from "./ui/button";

const kinds = ["users", "tasks", "notes"] as const;
const colors = ["bg-sky-600", "bg-emerald-600", "bg-violet-600"];

function useAdminData<T>(path: string, revision = 0) {
  const [result, setResult] = useState<{ path: string; revision: number; data?: T; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    api<T>("GET", path, undefined, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResult({ path, revision, data });
    }).catch((error: Error) => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiRequestError && error.status === 403) actions.selectView("profile");
      else setResult({ path, revision, error: error.message });
    });
    return () => controller.abort();
  }, [path, revision]);
  return result?.path === path && result.revision === revision ? result : undefined;
}

function Overview() {
  const locale = useLocale();
  const es = locale === "es";
  const [days, setDays] = useState(7);
  const [revision, setRevision] = useState(0);
  const result = useAdminData<AdminSummary>(`/api/admin/summary?days=${days}`, revision);
  const data = result?.data;
  const labels = es ? ["Cuentas", "Tareas", "Notas"] : ["Accounts", "Tasks", "Notes"];
  if (result?.error) return <div role="alert">{result.error} <Button onClick={() => setRevision(revision + 1)}>{es ? "Reintentar" : "Retry"}</Button></div>;
  if (!data) return <p role="status">{es ? "Cargando…" : "Loading…"}</p>;
  const max = Math.max(1, ...data.history.flatMap(row => kinds.map(kind => row[kind])));
  const date = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" });
  return <>
    <dl className="grid grid-cols-3 gap-2">
      {kinds.map((kind, i) => <div key={kind} className="ios-grouped-card p-3 md:p-5">
        <dt className="text-sm text-muted-foreground">{labels[i]}</dt>
        <dd className="mt-1 text-2xl font-semibold tabular-nums">{data.totals[kind].toLocaleString(locale)}</dd>
      </div>)}
    </dl>
    <section className="ios-grouped-card space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-medium">{es ? "Creaciones por día" : "Daily creations"}</h2>
        <select aria-label={es ? "Período" : "Period"} value={days} onChange={e => setDays(Number(e.target.value))} className="rounded-md border bg-background p-2">
          {[7, 30].map(n => <option key={n} value={n}>{n} {es ? "días" : "days"}</option>)}
        </select>
      </div>
      <div className="flex gap-4 text-sm">{labels.map((label, i) => <span key={label}><i className={`mr-1 inline-block size-2 rounded-full ${colors[i]}`} />{label}</span>)}</div>
      <div className="flex h-32 items-end gap-px border-b" aria-hidden="true">
        {data.history.map(row => <div key={row.day} className="flex h-full flex-1 items-end">{kinds.map((kind, i) =>
          <div key={kind} className={`flex-1 ${colors[i]}`} style={{ height: `${100 * row[kind] / max}%` }} />)}</div>)}
      </div>
      <div className="flex justify-between text-xs text-muted-foreground">{[data.history[0]!, data.history.at(-1)!].map(row => <span key={row.day}>{date.format(new Date(row.day))} UTC</span>)}</div>
      <details><summary className="cursor-pointer text-sm">{es ? "Ver cifras diarias" : "View daily figures"}</summary>
        <table className="mt-2 w-full text-left text-sm tabular-nums"><thead><tr><th>{es ? "Día" : "Day"}</th>{labels.map(label => <th key={label}>{label}</th>)}</tr></thead>
          <tbody>{data.history.map(row => <tr key={row.day}><td>{row.day}</td>{kinds.map(k => <td key={k}>{row[k]}</td>)}</tr>)}</tbody></table>
      </details>
      {new Date(data.history[0]!.day).getTime() < data.metricsStarted && <p className="text-sm text-muted-foreground">
        {es ? "Histórico parcial hasta el" : "Partial history through"} {date.format(data.metricsStarted)}.
      </p>}
    </section>
  </>;
}

function Users() {
  const es = useLocale() === "es";
  const me = useStore().user;
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const result = useAdminData<{ users: AdminUser[]; more: boolean }>(
    `/api/admin/users?q=${encodeURIComponent(search)}&page=${page}`, revision);
  const labels = {
    suspend: es ? "Suspender" : "Suspend", reactivate: es ? "Reactivar" : "Reactivate",
    promote: es ? "Dar permiso de admin" : "Grant admin access", demote: es ? "Quitar permiso de admin" : "Remove admin access",
    revoke: es ? "Cerrar sesiones" : "Revoke sessions",
  };
  async function change(user: AdminUser, action: keyof typeof labels) {
    if (!window.confirm(`${labels[action]} · ${user.username}?`)) return;
    setBusy(true);
    setMessage("");
    try {
      await api("POST", `/api/admin/users/${user.id}`, { action });
      if (user.id === me?.id) { window.location.reload(); return; }
      setMessage(es ? "Cambio guardado." : "Change saved.");
      setRevision(n => n + 1);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  }
  return <>
    <input type="search" aria-label={es ? "Buscar usuarios" : "Search users"} placeholder={es ? "Buscar por usuario o email" : "Search by username or email"}
      className="w-full rounded-lg border bg-background p-3" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} />
    {message && <p role="status">{message}</p>}
    {result?.error && <p role="alert">{result.error} <Button onClick={() => setRevision(revision + 1)}>{es ? "Reintentar" : "Retry"}</Button></p>}
    {!result && <p role="status">{es ? "Cargando…" : "Loading…"}</p>}
    {result?.data && <>
      {result.data.users.length === 0 && <p>{es ? "Sin resultados." : "No matching users."}</p>}
      <div className="divide-y rounded-xl border">{result.data.users.map(user => <details key={user.id} className="p-3">
        <summary className="cursor-pointer break-words">
          <strong>{user.username}</strong> · {user.is_guest ? (es ? "Invitado" : "Guest") : user.super_admin ? "Admin" : (es ? "Usuario" : "User")}
          {" · "}{user.suspended ? (es ? "Suspendido" : "Suspended") : (es ? "Activo" : "Active")}
        </summary>
        <p className="my-3 break-words text-sm text-muted-foreground">{user.email ?? "—"} · {es ? "Alta" : "Joined"} {new Date(user.created_at).toLocaleDateString(es ? "es" : "en")}</p>
        {!user.is_guest && <div className="flex flex-wrap gap-2">{([user.suspended ? "reactivate" : "suspend", user.super_admin ? "demote" : "promote", "revoke"] as const).map(action =>
          <Button variant="outline" key={action} disabled={busy || Boolean(user.suspended && action === "promote")} onClick={() => void change(user, action)}>{labels[action]}</Button>)}</div>}
      </details>)}</div>
      {(page > 0 || result.data.more) && <div className="flex gap-2"><Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>{es ? "Anterior" : "Previous"}</Button>
        <Button variant="outline" disabled={!result.data.more} onClick={() => setPage(page + 1)}>{es ? "Siguiente" : "Next"}</Button></div>}
    </>}
  </>;
}

export default function AdminView() {
  const es = useLocale() === "es";
  const [tab, setTab] = useState("summary");
  return <div className="mx-auto max-w-4xl space-y-6 px-5 pt-[max(2rem,env(safe-area-inset-top))] pb-32">
    <h1 className="text-2xl font-semibold">{es ? "Administración" : "Administration"}</h1>
    <div className="flex gap-2">{["summary", "users"].map((value, i) =>
      <Button key={value} variant={value === tab ? "secondary" : "ghost"} aria-pressed={value === tab} onClick={() => setTab(value)}>
        {(es ? ["Resumen", "Usuarios"] : ["Overview", "Users"])[i]}
      </Button>)}</div>
    {tab === "summary" ? <Overview /> : <Users />}
  </div>;
}
