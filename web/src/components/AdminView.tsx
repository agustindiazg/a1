import { useEffect, useState } from "react";
import type { AdminSummary, AdminUser } from "../../../shared/types.ts";
import { api, ApiRequestError } from "@/lib/api";
import { useLocale } from "@/lib/i18n";
import { actions, useStore } from "@/lib/store";
import { ArrowLeft, ArrowRight, ChevronDown, LayoutDashboard, ListChecks, NotebookPen, Search, UsersRound } from "lucide-react";
import { APP_ICON_URL } from "@/lib/env";
import { confirm } from "./ui/confirm";
import "./admin.css";
import { Button } from "./ui/button";

const kinds = ["users", "tasks", "notes"] as const;
const metricIcons = [UsersRound, ListChecks, NotebookPen];
type Metric = (typeof kinds)[number];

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

function Overview({ openUsers }: { openUsers: () => void }) {
  const locale = useLocale();
  const es = locale === "es";
  const [days, setDays] = useState(7);
  const [metric, setMetric] = useState<Metric>("tasks");
  const [revision, setRevision] = useState(0);
  const result = useAdminData<AdminSummary>(`/api/admin/summary?days=${days}`, revision);
  const data = result?.data;
  const labels = { users: es ? "Cuentas" : "Accounts", tasks: es ? "Tareas" : "Tasks", notes: es ? "Notas" : "Notes" };
  const date = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" });
  const sum = (key: Metric) => data?.history.reduce((total, row) => total + row[key], 0) ?? 0;
  const peak = Math.max(2, ...(data?.history.map(row => row[metric]) ?? []));
  const step = 10 ** Math.floor(Math.log10(peak / 2));
  const ceiling = Math.ceil(peak / (2 * step)) * 2 * step;
  return <>
    <header className="adm-heading">
      <h1>{es ? "Resumen del producto" : "Product overview"}</h1>
      <div className="adm-segment" aria-label={es ? "Período" : "Period"} role="group">
        {[7, 30].map(n => <button key={n} aria-pressed={days === n} onClick={() => setDays(n)}>{n} {es ? "días" : "days"}</button>)}
      </div>
    </header>
    {result?.error ? <div role="alert">{result.error} <Button onClick={() => setRevision(revision + 1)}>{es ? "Reintentar" : "Retry"}</Button></div> : <>
      <dl className="adm-metrics" aria-busy={!data}>
        {kinds.map((kind, i) => {
          const Icon = metricIcons[i]!;
          return <div key={kind} className="adm-card adm-metric" data-metric={kind}>
            <dt><span className="adm-icon"><Icon size={17} /></span>{labels[kind]}</dt>
            <dd>{data ? data.totals[kind].toLocaleString(locale) : "… "}</dd>
            <div className="adm-caption">{data && <><strong>+{sum(kind).toLocaleString(locale)}</strong> {es ? "en el período" : "in period"}</>}</div>
          </div>;
        })}
      </dl>
      <section className="adm-card adm-chart" data-metric={metric}>
        <div className="adm-heading"><h2>{es ? "Creaciones por día" : "Daily creations"}</h2>
          <select value={metric} aria-label={es ? "Métrica del gráfico" : "Chart metric"} onChange={e => setMetric(e.target.value as Metric)}>
            {kinds.map(kind => <option key={kind} value={kind}>{labels[kind]}</option>)}
          </select>
        </div>
        {data ? <>
          <div className="adm-plot" role="img" aria-label={`${labels[metric]} · ${sum(metric)} · ${days} ${es ? "días" : "days"}`}>
            <div className="adm-scale">{[ceiling, ceiling / 2, 0].map(n => <span key={n}>{n.toLocaleString(locale)}</span>)}</div>
            <div className="adm-bars">{data.history.map(row => <div className="adm-slot" key={row.day} title={`${row.day} · ${row[metric]}`}>
              <i style={{ height: `${row[metric] / ceiling * 100}%` }} />
            </div>)}</div>
          </div>
          <div className="adm-dates">{[0, Math.floor(days / 2), days - 1].map(i => <span key={i}>{date.format(new Date(data.history[i]!.day))}</span>)}</div>
          <details className="adm-daily"><summary>{es ? "Detalle diario" : "Daily breakdown"} <ChevronDown size={15} /></summary>
            <table><thead><tr><th>UTC</th>{kinds.map(k => <th key={k}>{labels[k]}</th>)}</tr></thead>
              <tbody>{data.history.map(row => <tr key={row.day}><td>{date.format(new Date(row.day))}</td>{kinds.map(k => <td key={k}>{row[k]}</td>)}</tr>)}</tbody>
            </table>
          </details>
          {new Date(data.history[0]!.day).getTime() < data.metricsStarted && <p className="adm-caption">{es ? "Histórico parcial hasta el" : "Partial history through"} {date.format(data.metricsStarted)} · UTC</p>}
        </> : <p role="status">{es ? "Cargando…" : "Loading…"}</p>}
      </section>
    </>}
    <section className="adm-card adm-directory">
      <div className="adm-heading"><h2>{es ? "Últimas cuentas" : "Recent accounts"}</h2><button onClick={openUsers} className="adm-link">{es ? "Ver usuarios" : "View users"} <ArrowRight size={15} /></button></div>
      <RecentAccounts />
    </section>
  </>;
}

function AccountRow({ user, children }: { user: AdminUser; children?: React.ReactNode }) {
  const locale = useLocale();
  const es = locale === "es";
  const info = <>
    <span className="adm-person"><span className="adm-avatar" aria-hidden="true">{user.username.slice(0, 2).toUpperCase()}</span><span><strong>{user.username}</strong>
      <small>{user.is_guest ? (es ? "Invitado" : "Guest") : user.super_admin ? "Super admin" : (es ? "Usuario" : "User")}</small></span></span>
    <span className="adm-status" data-suspended={!!user.suspended}>{user.suspended ? (es ? "Suspendido" : "Suspended") : (es ? "Activo" : "Active")}</span>
    <time dateTime={new Date(user.created_at).toISOString()}>{new Date(user.created_at).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" })}</time>
  </>;
  return children ? <details className="adm-entry"><summary className="adm-row">{info}<ChevronDown size={16} /></summary>{children}</details> : <div className="adm-row">{info}</div>;
}

function RecentAccounts() {
  const es = useLocale() === "es";
  const [revision, setRevision] = useState(0);
  const result = useAdminData<{ users: AdminUser[] }>("/api/admin/users?page=0", revision);
  if (result?.error) return <p role="alert">{result.error} <Button onClick={() => setRevision(revision + 1)}>{es ? "Reintentar" : "Retry"}</Button></p>;
  if (!result?.data) return <p role="status">{es ? "Cargando…" : "Loading…"}</p>;
  return result.data.users.slice(0, 5).map(user => <AccountRow key={user.id} user={user} />);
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
    if (!(await confirm({ title: labels[action], description: `@${user.username}`, action: labels[action],
      destructive: ["suspend", "demote", "revoke"].includes(action) }))) return;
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
    <header className="adm-heading"><h1>{es ? "Usuarios" : "Users"}</h1></header>
    <label className="adm-search"><Search size={18} /><input type="search" aria-label={es ? "Buscar usuarios" : "Search users"} placeholder={es ? "Buscar por usuario o email" : "Search by username or email"}
      className="min-w-0 flex-1 bg-transparent" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} /></label>
    {message && <p role="status">{message}</p>}
    {result?.error && <p role="alert">{result.error} <Button onClick={() => setRevision(revision + 1)}>{es ? "Reintentar" : "Retry"}</Button></p>}
    {!result && <p role="status">{es ? "Cargando…" : "Loading…"}</p>}
    {result?.data && <>
      {result.data.users.length === 0 && <p>{es ? "Sin resultados." : "No matching users."}</p>}
      <div className="adm-card adm-directory">{result.data.users.map(user => <AccountRow key={user.id} user={user}>
        <div className="adm-entry-body"><p className="mb-3 text-sm text-muted-foreground">{user.email ?? (es ? "Sin email" : "No email")}</p>
        {!user.is_guest && <div className="flex flex-wrap gap-2">{([user.suspended ? "reactivate" : "suspend", user.super_admin ? "demote" : "promote", "revoke"] as const).map(action =>
          <Button variant="outline" key={action} disabled={busy || Boolean(user.suspended && action === "promote")} onClick={() => void change(user, action)}>{labels[action]}</Button>)}</div>}
        </div>
      </AccountRow>)}</div>
      {(page > 0 || result.data.more) && <div className="flex gap-2"><Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>{es ? "Anterior" : "Previous"}</Button>
        <Button variant="outline" disabled={!result.data.more} onClick={() => setPage(page + 1)}>{es ? "Siguiente" : "Next"}</Button></div>}
    </>}
  </>;
}

export default function AdminView() {
  const es = useLocale() === "es";
  const username = useStore().user?.username ?? "";
  const [tab, setTab] = useState(() => location.hash === "#users" ? "users" : "summary");
  useEffect(() => {
    const sync = () => setTab(location.hash === "#users" ? "users" : "summary");
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const title = es ? "Administración" : "Administration";
  return <div className="adm-shell">
    <aside className="adm-rail">
      <div className="adm-brand"><img src={APP_ICON_URL} alt="A1" /><strong>{title}</strong></div>
      <nav aria-label={title}>
        <a href="#summary" aria-current={tab === "summary" ? "page" : undefined}><LayoutDashboard size={17} />{es ? "Resumen" : "Overview"}</a>
        <a href="#users" aria-current={tab === "users" ? "page" : undefined}><UsersRound size={17} />{es ? "Usuarios" : "Users"}</a>
      </nav>
      <div className="adm-rail-foot"><button onClick={() => actions.selectView("projects")}><ArrowLeft size={17} />{es ? "Volver a A1" : "Back to A1"}</button>
        <div className="adm-identity"><span className="adm-avatar">{username.slice(0, 2).toUpperCase()}</span><strong>{username}</strong></div>
      </div>
    </aside>
    <main key={tab} className="adm-main"><div className="adm-content">
      {tab === "summary" ? <Overview openUsers={() => { location.hash = "users"; }} /> : <Users />}
    </div></main>
  </div>;
}
