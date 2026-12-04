import { useEffect, useState } from "react";
import type { AdminAction, AdminAuditEntry, AdminSummary, AdminUser } from "../../../shared/types.ts";
import { api, ApiRequestError } from "@/lib/api";
import { useLocale } from "@/lib/i18n";
import { actions, useStore } from "@/lib/store";
import { ArrowLeft, ArrowRight, ChevronDown, LayoutDashboard, ListChecks, NotebookPen, Search, UsersRound, UserRoundCheck, CalendarDays, History, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useShortcut } from "@ui-sdk/react/shortcuts";
import { SIDEBAR_SHORTCUT, toggleSidebar, useSidebarCollapsed } from "@/lib/sidebar";
import { APP_ICON_URL } from "@/lib/env";
import { confirm } from "./ui/confirm";
import "./admin.css";
import { Button } from "./ui/button";

const kinds = ["users", "tasks", "notes"] as const;
const seriesColors = { users: "var(--adm-blue)", tasks: "var(--adm-teal)", notes: "var(--adm-purple)" };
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
  const [revision, setRevision] = useState(0);
  const [series, setSeries] = useState<Metric | "all">("all");
  const result = useAdminData<AdminSummary>(`/api/admin/summary?days=${days}`, revision);
  const data = result?.data;
  const labels = { users: es ? "Cuentas" : "Accounts", tasks: es ? "Tareas" : "Tasks", notes: es ? "Notas" : "Notes" };
  const date = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" });
  const fmt = (day: string) => date.format(new Date(day));
  const format = (n: number) => n.toLocaleString(locale);
  const metrics = data && [
    { label: es ? "Cuentas registradas" : "Registered accounts", icon: UserRoundCheck, count: data.totals.users - data.breakdown.guests,
      detail: es ? `De ${format(data.totals.users)} cuentas actuales` : `Of ${format(data.totals.users)} current accounts` },
    { label: es ? "Cuentas invitadas" : "Guest accounts", icon: UsersRound, count: data.breakdown.guests,
      detail: es ? "Acceso sin contraseña" : "Passwordless guest access" },
    { label: es ? "Tareas actuales" : "Current tasks", icon: ListChecks, count: data.totals.tasks,
      detail: es ? `${format(data.breakdown.openTasks)} pendientes · ${format(data.totals.tasks - data.breakdown.openTasks)} completadas` : `${format(data.breakdown.openTasks)} open · ${format(data.totals.tasks - data.breakdown.openTasks)} completed` },
    { label: es ? "Notas actuales" : "Current notes", icon: NotebookPen, count: data.totals.notes,
      detail: es ? `${format(data.breakdown.projectNotes)} de proyecto · ${format(data.totals.notes - data.breakdown.projectNotes)} privadas` : `${format(data.breakdown.projectNotes)} project · ${format(data.totals.notes - data.breakdown.projectNotes)} private` },
  ];
  return <>
    <header className="adm-heading adm-page-title">
      <h1>{es ? "Resumen del producto" : "Product overview"}</h1>
      <span className="adm-asof"><CalendarDays size={15} />{new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" }).format(Date.now())}</span>
    </header>
    {result?.error ? <div role="alert">{result.error} <Button onClick={() => setRevision(revision + 1)}>{es ? "Reintentar" : "Retry"}</Button></div> : <>
      <dl className="adm-metrics" aria-busy={!data}>
        {metrics?.map(({label, icon: Icon, count, detail}) => <div key={label} className="adm-card adm-metric">
          <dt>{label}<Icon size={17} aria-hidden="true" /></dt>
          <dd>{format(count)}</dd>
          <div className="adm-caption">{detail}</div>
        </div>)}
      </dl>
      <section className="adm-card adm-chart">
        <div className="adm-heading"><div><h2>{es ? "Actividad del producto" : "Product activity"}</h2>
          <p className="adm-caption">{es ? "Creaciones diarias, incluidas las que después se eliminaron." : "Daily creations, including records later deleted."}</p></div>
          <div className="adm-segment" aria-label={es ? "Período" : "Period"} role="group">
            {[7, 30].map(n => <button key={n} aria-pressed={days === n} onClick={() => setDays(n)}>{n} {es ? "días" : "days"}</button>)}
          </div>
        </div>
        {data ? <>
          <div className="adm-legend" role="group" aria-label={es ? "Series" : "Chart series"}>
            {kinds.map(k => <button key={k} aria-pressed={series === k} onClick={() => setSeries(series === k ? "all" : k)}
              data-muted={series !== "all" && series !== k}><i style={{background: seriesColors[k]}} />{labels[k]}</button>)}
          </div>
          <div className="adm-area">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <AreaChart accessibilityLayer data={data.history} margin={{ top: 8, right: 14, bottom: 0, left: 0 }}>
                <defs>{kinds.map(k => <linearGradient key={k} id={`admin-fill-${k}`} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0%" stopColor={seriesColors[k]} stopOpacity={0.35} /><stop offset="100%" stopColor={seriesColors[k]} stopOpacity={0.02} />
                </linearGradient>)}</defs>
                <CartesianGrid vertical={false} stroke="var(--adm-edge)" strokeDasharray="3 4" />
                <XAxis dataKey="day" tickFormatter={fmt} minTickGap={26} tickMargin={9} tickLine={false} axisLine={false} />
                <YAxis width={36} allowDecimals={false} tickLine={false} axisLine={false} />
                <Tooltip isAnimationActive={false} cursor={{ stroke: "var(--adm-muted)", strokeDasharray: "4 3" }}
                  content={({active, payload, label}) => active && payload?.length ? <div className="adm-tooltip" role="status">
                    <strong>{fmt(String(label))} · UTC</strong>
                    {payload.map(item => <div key={String(item.dataKey)}><i style={{ background: item.color }} />
                      <span>{item.name}</span><b>{format(Number(item.value))}</b></div>)}
                  </div> : null} />
                {kinds.filter(k => series === "all" || k === series).map(k => <Area key={k} dataKey={k} name={labels[k]}
                  type="linear" stroke={seriesColors[k]} strokeWidth={2} fill={`url(#admin-fill-${k})`}
                  activeDot={{ r: 4, stroke: "var(--adm-card)", strokeWidth: 2 }} isAnimationActive={false} />)}
              </AreaChart>
            </ResponsiveContainer>
          </div>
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
    {children && <span className="adm-counts">
      <span>{user.projectCount} {es ? "proyectos" : "projects"}</span>
      <span>{user.taskCount} {es ? "tareas" : "tasks"}</span>
      <span>{user.noteCount} {es ? "notas" : "notes"}</span>
    </span>}
    <span className="adm-status" data-suspended={!!(user.suspended || user.orphan)}>{user.orphan ? (es ? "Huérfano" : "Orphaned") : user.suspended ? (es ? "Suspendido" : "Suspended") : (es ? "Activo" : "Active")}</span>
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
  return <><div className="adm-row adm-columns" aria-hidden="true"><span>{es ? "Cuenta" : "Account"}</span><span>{es ? "Estado" : "Status"}</span><span>{es ? "Fecha de alta" : "Joined"}</span></div>
    {result.data.users.slice(0, 5).map(user => <AccountRow key={user.id} user={user} />)}</>;
}

function Users() {
  const es = useLocale() === "es";
  const me = useStore().user;
  const [onlyOrphans, setOnlyOrphans] = useState(false);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const result = useAdminData<{ users: AdminUser[]; more: boolean }>(
    `/api/admin/users?q=${encodeURIComponent(search)}&page=${page}&orphans=${Number(onlyOrphans)}`, revision);
  const labels = {
    suspend: es ? "Suspender" : "Suspend", reactivate: es ? "Reactivar" : "Reactivate",
    promote: es ? "Dar permiso de admin" : "Grant admin access", demote: es ? "Quitar permiso de admin" : "Remove admin access",
    deleteOrphan: es ? "Eliminar invitado" : "Delete guest",
    revoke: es ? "Cerrar sesiones" : "Revoke sessions",
  };
  async function change(user: AdminUser, action: keyof typeof labels) {
    const description = action === "deleteOrphan"
      ? (es ? `Se eliminarán @${user.username} y su contenido privado. Los proyectos compartidos seguirán disponibles para sus miembros.`
        : `This deletes @${user.username} and their private content. Shared projects stay available to their members.`)
      : `@${user.username}`;
    if (!(await confirm({ title: labels[action], description, action: labels[action],
      destructive: ["suspend", "demote", "revoke", "deleteOrphan"].includes(action) }))) return;
    setBusy(true);
    setMessage("");
    try {
      await api("POST", `/api/admin/users/${user.id}`, { action });
      if (user.id === me?.id) { window.location.reload(); return; }
      setMessage(es ? "Cambio guardado." : "Change saved.");
      if (action === "deleteOrphan" && page > 0 && result?.data?.users.length === 1) setPage(page - 1);
      setRevision(n => n + 1);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); }
  }
  return <>
    <header className="adm-heading"><h1>{es ? "Usuarios" : "Users"}</h1></header>
    <label className="adm-search"><Search size={18} /><input type="search" aria-label={es ? "Buscar usuarios" : "Search users"} placeholder={es ? "Buscar por usuario o email" : "Search by username or email"}
      className="min-w-0 flex-1 bg-transparent" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} /></label>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onlyOrphans} onChange={e => { setOnlyOrphans(e.target.checked); setPage(0); }} />
      {es ? "Solo invitados huérfanos" : "Only orphaned guests"}</label>
    {onlyOrphans && <p className="adm-caption">{es ? "Invitados sin sesiones ni credenciales de acceso vigentes." : "Guests without a valid session or access credential."}</p>}
    {message && <p role="status">{message}</p>}
    {result?.error && <p role="alert">{result.error} <Button onClick={() => setRevision(revision + 1)}>{es ? "Reintentar" : "Retry"}</Button></p>}
    {!result && <p role="status">{es ? "Cargando…" : "Loading…"}</p>}
    {result?.data && <>
      {result.data.users.length === 0 && <p>{es ? "Sin resultados." : "No matching users."}</p>}
      <div className="adm-card adm-directory">{result.data.users.map(user => <AccountRow key={user.id} user={user}>
        <div className="adm-entry-body"><p className="mb-2 text-sm">{es ? "Se cuentan las tareas y notas de todos sus proyectos, incluidos los compartidos, y sus notas privadas. Se excluye la papelera." : "Counts include tasks in their projects and private or project notes. Trash is excluded."}</p><p className="mb-3 text-sm text-muted-foreground">{user.email ?? (es ? "Sin email" : "No email")}</p>
        {Boolean(user.orphan) && <Button variant="outline" disabled={busy} onClick={() => void change(user, "deleteOrphan")}>{labels.deleteOrphan}</Button>}
        {!user.is_guest && <div className="flex flex-wrap gap-2">{([user.suspended ? "reactivate" : "suspend", user.super_admin ? "demote" : "promote", "revoke"] as const).map(action =>
          <Button variant="outline" key={action} disabled={busy || Boolean(user.suspended && action === "promote")} onClick={() => void change(user, action)}>{labels[action]}</Button>)}</div>}
        </div>
      </AccountRow>)}</div>
      {(page > 0 || result.data.more) && <div className="flex gap-2"><Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>{es ? "Anterior" : "Previous"}</Button>
        <Button variant="outline" disabled={!result.data.more} onClick={() => setPage(page + 1)}>{es ? "Siguiente" : "Next"}</Button></div>}
    </>}
  </>;
}

const auditVerbs: Record<AdminAction, [es: string, en: string]> = {
  promote: ["dio permiso de admin a", "granted admin access to"],
  demote: ["quitó el permiso de admin a", "removed admin access from"],
  suspend: ["suspendió a", "suspended"],
  reactivate: ["reactivó a", "reactivated"],
  revoke: ["cerró las sesiones de", "revoked the sessions of"],
  deleteOrphan: ["eliminó al invitado", "deleted the guest"],
};

function Activity() {
  const locale = useLocale();
  const es = locale === "es";
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const result = useAdminData<{ entries: AdminAuditEntry[]; more: boolean }>(`/api/admin/audit?page=${page}`, revision);
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const deleted = es ? "cuenta eliminada" : "deleted account";
  return <>
    <header className="adm-heading adm-page-title"><h1>{es ? "Actividad" : "Activity"}</h1></header>
    <p className="adm-caption">{es ? "Cada cambio hecho desde Administración, del más reciente al más antiguo." : "Every change made from Administration, newest first."}</p>
    {result?.error && <p role="alert">{result.error} <Button onClick={() => setRevision(revision + 1)}>{es ? "Reintentar" : "Retry"}</Button></p>}
    {!result && <p role="status">{es ? "Cargando…" : "Loading…"}</p>}
    {result?.data && <>
      {result.data.entries.length === 0 ? <p>{es ? "Todavía no hay cambios registrados." : "No changes recorded yet."}</p> :
        <ol className="adm-card adm-directory adm-audit">{result.data.entries.map(entry => <li key={entry.id} className="adm-audit-row">
          <span><strong>@{entry.actorName ?? deleted}</strong> {auditVerbs[entry.action]?.[es ? 0 : 1] ?? entry.action}{" "}
            <strong>{entry.targetName ? `@${entry.targetName}` : `#${entry.targetId}`}</strong>
            {entry.targetDeleted && entry.action !== "deleteOrphan" ? <small> ({deleted})</small> : null}</span>
          <time dateTime={new Date(entry.createdAt).toISOString()}>{when.format(entry.createdAt)}</time>
        </li>)}</ol>}
      {(page > 0 || result.data.more) && <div className="flex gap-2"><Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>{es ? "Anterior" : "Previous"}</Button>
        <Button variant="outline" disabled={!result.data.more} onClick={() => setPage(page + 1)}>{es ? "Siguiente" : "Next"}</Button></div>}
    </>}
  </>;
}

const tabs = ["summary", "users", "activity"] as const;
type Tab = (typeof tabs)[number];
const tabFromHash = (): Tab => tabs.find(t => location.hash === `#${t}`) ?? "summary";

export default function AdminView() {
  const es = useLocale() === "es";
  const username = useStore().user?.username ?? "";
  const [tab, setTab] = useState(tabFromHash);
  useEffect(() => {
    const sync = () => setTab(tabFromHash());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const title = es ? "Administración" : "Administration";
  const collapsed = useSidebarCollapsed();
  const toggleLabel = collapsed ? (es ? "Expandir menú" : "Expand sidebar") : (es ? "Plegar menú" : "Collapse sidebar");
  const back = es ? "Volver a A1" : "Back to A1";
  useShortcut(SIDEBAR_SHORTCUT, () => {
    if (window.matchMedia("(min-width: 768px)").matches) toggleSidebar();
  }, { description: "Toggle sidebar" });
  return <div className="adm-shell" data-collapsed={collapsed}>
    <aside className="adm-rail">
      <div className="adm-brand"><img src={APP_ICON_URL} alt="A1" /><strong>{title}</strong>
        <button className="adm-toggle" aria-label={toggleLabel} aria-expanded={!collapsed} aria-controls="admin-navigation"
          title={toggleLabel} onClick={toggleSidebar}>{collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}</button>
      </div>
      <nav aria-label={title} id="admin-navigation">
        {[{ key: "summary", label: es ? "Resumen" : "Overview", Icon: LayoutDashboard },
          { key: "users", label: es ? "Usuarios" : "Users", Icon: UsersRound },
          { key: "activity", label: es ? "Actividad" : "Activity", Icon: History }].map(({ key, label, Icon }) =>
          <a key={key} href={`#${key}`} aria-current={tab === key ? "page" : undefined} aria-label={label} title={label}>
            <Icon size={17} aria-hidden="true" /><span>{label}</span>
          </a>)}
      </nav>
      <div className="adm-rail-foot"><button aria-label={back} title={back} onClick={() => actions.selectView("projects")}><ArrowLeft size={17} /><span>{back}</span></button>
        <div className="adm-identity"><span className="adm-avatar">{username.slice(0, 2).toUpperCase()}</span><strong>{username}</strong></div>
      </div>
    </aside>
    <main key={tab} className="adm-main"><div className="adm-content">
      {tab === "summary" ? <Overview openUsers={() => { location.hash = "users"; }} /> : tab === "users" ? <Users /> : <Activity />}
    </div></main>
  </div>;
}
