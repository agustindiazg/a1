import { Fragment, useEffect, useState } from "react";
import type { AdminAction, AdminAuditEntry, AdminBulkResult, AdminSummary, AdminUser, AdminUserFilter, AdminUserPage } from "../../../shared/types.ts";
import { api, ApiRequestError } from "@/lib/api";
import { useLocale } from "@/lib/i18n";
import { actions, useStore } from "@/lib/store";
import { ArrowLeft, ArrowRight, ChevronDown, LayoutDashboard, ListChecks, NotebookPen, Search, UsersRound, UserRoundCheck, CalendarDays, History, Ban, ChevronLeft, ChevronRight, CircleCheck, LogOut, MoreHorizontal, ShieldCheck, ShieldOff, Trash2, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, useActiveTooltipLabel } from "recharts";
import { useShortcut } from "@ui-sdk/react/shortcuts";
import { SIDEBAR_SHORTCUT, toggleSidebar, useSidebarCollapsed } from "@/lib/sidebar";
import { APP_ICON_URL } from "@/lib/env";
import { confirm } from "./ui/confirm";
import "./admin.css";
import { Button, buttonVariants } from "./ui/button";
import { Badge } from "./ui/badge";
import { Menu, MenuContent, MenuItem, MenuItemIcon, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { cn } from "@/lib/utils";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { formatRelativeTime } from "@/lib/dates";

const kinds = ["users", "tasks", "notes"] as const;
const seriesColors = { users: "var(--adm-blue)", tasks: "var(--adm-orange)", notes: "var(--adm-purple)" };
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

/** Reports the chart's active day (mouse hover or arrow keys through accessibilityLayer) to the headline. */
function ActiveDay({ onChange }: { onChange: (day: string | null) => void }) {
  const label = useActiveTooltipLabel();
  useEffect(() => { onChange(label == null ? null : String(label)); }, [label, onChange]);
  return null;
}

/** One series at a time as daily bars, like iOS: the period total (or the active day) as the headline and a dashed daily average. */
function ActivityChart({ history, days, labels }: { history: AdminSummary["history"]; days: number; labels: Record<Metric, string> }) {
  const locale = useLocale();
  const es = locale === "es";
  const [series, setSeries] = useState<Metric>("users");
  const [active, setActive] = useState<string | null>(null);
  const units = es ? { users: "cuentas nuevas", tasks: "tareas creadas", notes: "notas creadas" } : { users: "new accounts", tasks: "tasks created", notes: "notes created" };
  const total = history.reduce((sum, d) => sum + d[series], 0);
  const average = history.length ? total / history.length : 0;
  const activeRow = active ? history.find(d => d.day === active) : undefined;
  const short = new Intl.DateTimeFormat(locale, days === 7 ? { weekday: "short", day: "numeric", timeZone: "UTC" } : { month: "short", day: "numeric", timeZone: "UTC" });
  const long = new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  const number = (n: number, digits = 0) => n.toLocaleString(locale, { maximumFractionDigits: digits });
  return <>
    <div className="adm-segment adm-series" role="group" aria-label={es ? "Serie" : "Series"}>
      {kinds.map(k => <button key={k} aria-pressed={series === k} onClick={() => setSeries(k)}><i style={{ background: seriesColors[k] }} />{labels[k]}</button>)}
    </div>
    <div className="adm-headline" aria-live="polite">
      <span className="adm-eyebrow">{activeRow ? (es ? "En el día" : "On the day") : "Total"}</span>
      <p><strong>{number(activeRow ? activeRow[series] : total)}</strong> <span>{units[series]}</span></p>
      <span className="adm-caption">{activeRow ? `${long.format(new Date(activeRow.day))} · UTC`
        : es ? `Últimos ${days} días · ${number(average, 1)} por día en promedio` : `Last ${days} days · ${number(average, 1)} per day on average`}</span>
    </div>
    <div className="adm-area" onMouseLeave={() => setActive(null)}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <BarChart accessibilityLayer data={history} margin={{ top: 14, right: 0, bottom: 0, left: 0 }} barCategoryGap={days === 7 ? "28%" : "18%"}>
          <CartesianGrid vertical={false} stroke="var(--adm-edge)" strokeDasharray="3 4" />
          <XAxis dataKey="day" tickFormatter={day => short.format(new Date(day))} minTickGap={18} tickMargin={9} tickLine={false} axisLine={false} />
          <YAxis orientation="right" width={40} allowDecimals={false} tickLine={false} axisLine={false} />
          <Tooltip content={() => null} cursor={false} isAnimationActive={false} />
          <ActiveDay onChange={setActive} />
          {!activeRow && total > 0 && <ReferenceLine y={average} stroke="var(--adm-muted)" strokeDasharray="4 4"
            label={{ value: es ? "Promedio" : "Average", position: "insideTopLeft", fill: "var(--adm-muted)", fontSize: 11 }} />}
          <Bar dataKey={series} name={labels[series]} fill={seriesColors[series]} radius={days === 7 ? [6, 6, 0, 0] : [3, 3, 0, 0]} isAnimationActive={false}>
            {history.map(d => <Cell key={d.day} fillOpacity={!activeRow || activeRow.day === d.day ? 1 : 0.3} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  </>;
}

function Overview({ openUsers }: { openUsers: () => void }) {
  const locale = useLocale();
  const es = locale === "es";
  const [days, setDays] = useState(7);
  const [revision, setRevision] = useState(0);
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
          <ActivityChart history={data.history} days={days} labels={labels} />
          <details className="adm-daily"><summary>{es ? "Detalle diario" : "Daily breakdown"} <ChevronDown size={15} /></summary>
            <table><thead><tr><th>UTC</th>{kinds.map(k => <th key={k}>{labels[k]}</th>)}</tr></thead>
              <tbody>{data.history.map(row => <tr key={row.day}><td>{date.format(new Date(row.day))}</td>{kinds.map(k => <td key={k}>{row[k]}</td>)}</tr>)}</tbody>
            </table>
          </details>
          {new Date(data.history[0]!.day).getTime() < data.metricsStarted && <p className="adm-caption">{es ? "Histórico parcial hasta el" : "Partial history through"} {date.format(data.metricsStarted)} · UTC</p>}
        </> : <p role="status">{es ? "Cargando…" : "Loading…"}</p>}
      </section>
    </>}
    <section className="adm-card adm-recent">
      <div className="adm-heading"><h2>{es ? "Últimas cuentas" : "Recent accounts"}</h2><button onClick={openUsers} className="adm-link">{es ? "Ver usuarios" : "View users"} <ArrowRight size={15} /></button></div>
      <RecentAccounts />
    </section>
  </>;
}

const accountStatus = (u: AdminUser, es: boolean) => u.suspended ? ["suspended", es ? "Suspendida" : "Suspended"]
  : u.orphan ? ["orphan", es ? "Huérfana" : "Orphaned"] : ["active", es ? "Activa" : "Active"];

function AccountCells({ user, you }: { user: AdminUser; you?: boolean }) {
  const es = useLocale() === "es";
  const [statusKey, statusLabel] = accountStatus(user, es);
  const role = user.super_admin ? "Super admin" : user.is_guest ? (es ? "Invitado" : "Guest") : (es ? "Usuario" : "User");
  return <>
    <td><span className="adm-person"><span className="adm-avatar" aria-hidden="true">{user.username.slice(0, 2).toUpperCase()}</span>
      <span><strong>{user.username}{you && <small> · {es ? "vos" : "you"}</small>}</strong><small>{user.email ?? (es ? "Sin email" : "No email")}</small></span></span></td>
    <td><Badge variant={user.super_admin ? "default" : user.is_guest ? "outline" : "secondary"}>{role}</Badge></td>
    <td><span className="adm-status" data-state={statusKey}>{statusLabel}</span></td>
  </>;
}

function RecentAccounts() {
  const locale = useLocale();
  const es = locale === "es";
  const [revision, setRevision] = useState(0);
  const result = useAdminData<AdminUserPage>("/api/admin/users?page=0", revision);
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  if (result?.error) return <p role="alert" className="adm-empty">{result.error} <Button onClick={() => setRevision(revision + 1)}>{es ? "Reintentar" : "Retry"}</Button></p>;
  return <table className="adm-table" aria-busy={!result?.data}>
    <thead><tr>
      <th scope="col">{es ? "Cuenta" : "Account"}</th><th scope="col">{es ? "Rol" : "Role"}</th><th scope="col">{es ? "Estado" : "Status"}</th>
      <th scope="col" className="adm-num">{es ? "Tareas" : "Tasks"}</th><th scope="col" className="adm-num">{es ? "Alta" : "Joined"}</th>
    </tr></thead>
    <tbody>
      {!result?.data && <tr><td colSpan={5} className="adm-empty" role="status">{es ? "Cargando…" : "Loading…"}</td></tr>}
      {result?.data?.users.slice(0, 5).map(user => <tr key={user.id}>
        <AccountCells user={user} />
        <td className="adm-num">{user.taskCount.toLocaleString(locale)}</td>
        <td className="adm-num adm-muted"><time dateTime={new Date(user.created_at).toISOString()}>{day.format(user.created_at)}</time></td>
      </tr>)}
    </tbody>
  </table>;
}

type UserAction = "suspend" | "reactivate" | "promote" | "demote" | "revoke" | "deleteOrphan";

function actionsFor(user: AdminUser): UserAction[][] {
  if (user.is_guest) return user.orphan ? [["deleteOrphan"]] : [];
  return [[user.super_admin ? "demote" : "promote", "revoke"], [user.suspended ? "reactivate" : "suspend"]]
    .map(group => group.filter(a => !(a === "promote" && user.suspended)) as UserAction[]);
}

const bulkActions = ["revoke", "suspend", "reactivate", "deleteOrphan"] as const;
type BulkAction = (typeof bulkActions)[number];
const appliesTo: Record<BulkAction, (u: AdminUser) => boolean> = {
  revoke: u => !u.is_guest,
  suspend: u => !u.is_guest && !u.suspended,
  reactivate: u => !u.is_guest && !!u.suspended,
  deleteOrphan: u => !!u.orphan,
};

function Users() {
  const locale = useLocale();
  const es = locale === "es";
  const me = useStore().user;
  const [filter, setFilter] = useState<AdminUserFilter>("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const path = `/api/admin/users?q=${encodeURIComponent(search)}&page=${page}&filter=${filter}`;
  const result = useAdminData<AdminUserPage>(path, revision);
  const data = result?.data;
  // Selection belongs to the rows on screen: a new page, filter, search or reload starts empty.
  const [selection, setSelection] = useState<{ key: string; users: Map<number, AdminUser> }>({ key: "", users: new Map() });
  const selectionKey = `${path}#${revision}`;
  const selected = selection.key === selectionKey ? selection.users : new Map<number, AdminUser>();
  const selectable = data?.users.filter(u => u.id !== me?.id) ?? [];
  const allSelected = selectable.length > 0 && selectable.every(u => selected.has(u.id));
  const activeGuests = [...selected.values()].filter(u => u.is_guest && !u.orphan).length;
  function select(users: AdminUser[], on: boolean) {
    const next = new Map(selected);
    for (const u of users) on ? next.set(u.id, u) : next.delete(u.id);
    setSelection({ key: selectionKey, users: next });
  }
  const labels: Record<UserAction, string> = {
    suspend: es ? "Suspender cuenta" : "Suspend account", reactivate: es ? "Reactivar cuenta" : "Reactivate account",
    promote: es ? "Dar permiso de admin" : "Grant admin access", demote: es ? "Quitar permiso de admin" : "Remove admin access",
    deleteOrphan: es ? "Eliminar invitado" : "Delete guest", revoke: es ? "Cerrar sesiones" : "Revoke sessions",
  };
  const icons: Record<UserAction, typeof ShieldCheck> = {
    suspend: Ban, reactivate: CircleCheck, promote: ShieldCheck, demote: ShieldOff, revoke: LogOut, deleteOrphan: Trash2,
  };
  const destructive = (a: UserAction) => a === "suspend" || a === "deleteOrphan";
  const filters: [AdminUserFilter, string][] = [
    ["all", es ? "Todas" : "All"], ["registered", es ? "Registradas" : "Registered"], ["guests", es ? "Invitadas" : "Guests"],
    ["orphans", es ? "Huérfanas" : "Orphaned"], ["suspended", es ? "Suspendidas" : "Suspended"], ["admins", "Admins"],
  ];
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  const fmt = (n: number) => n.toLocaleString(locale);
  const bulkLabels: Record<BulkAction, string> = {
    revoke: es ? "Cerrar sesiones" : "Revoke sessions", suspend: es ? "Suspender" : "Suspend",
    reactivate: es ? "Reactivar" : "Reactivate", deleteOrphan: es ? "Eliminar invitados" : "Delete guests",
  };
  async function bulk(action: BulkAction) {
    const targets = [...selected.values()].filter(appliesTo[action]);
    const names = targets.slice(0, 5).map(u => "@" + u.username).join(", ") + (targets.length > 5 ? (es ? ` y ${targets.length - 5} más` : ` and ${targets.length - 5} more`) : "");
    const skipped = selected.size - targets.length;
    const description = (es ? `Se aplicará a ${targets.length} ${targets.length === 1 ? "cuenta" : "cuentas"}: ${names}.` : `Applies to ${targets.length} ${targets.length === 1 ? "account" : "accounts"}: ${names}.`)
      + (skipped ? (es ? ` ${skipped} de la selección no aplican y se omiten.` : ` ${skipped} selected don't apply and are skipped.`) : "");
    const title = `${bulkLabels[action]} (${targets.length})`;
    if (!(await confirm({ title, description, action: bulkLabels[action], destructive: action !== "reactivate" }))) return;
    setBusy(true);
    setMessage(undefined);
    try {
      const { results } = await api<{ results: AdminBulkResult[] }>("POST", "/api/admin/bulk", { action, ids: targets.map(u => u.id) });
      const failed = results.filter((r): r is Extract<AdminBulkResult, { ok: false }> => !r.ok);
      const done = results.length - failed.length;
      const detail = failed.map(f => `@${targets.find(u => u.id === f.id)?.username ?? f.id}: ${f.error}`).join(" · ");
      setMessage({ error: failed.length > 0, text: (es ? `${bulkLabels[action]}: ${done} de ${results.length} listas.` : `${bulkLabels[action]}: ${done} of ${results.length} done.`) + (detail ? " " + detail : "") });
      if (action === "deleteOrphan" && page > 0 && done === data?.users.length) setPage(page - 1);
      setRevision(n => n + 1);
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : String(err), error: true });
    } finally { setBusy(false); }
  }
  async function change(user: AdminUser, action: UserAction) {
    const description = {
      deleteOrphan: es ? `Se eliminarán @${user.username} y su contenido privado. Los proyectos compartidos seguirán disponibles para sus miembros.`
        : `This deletes @${user.username} and their private content. Shared projects stay available to their members.`,
      suspend: es ? `@${user.username} no podrá entrar ni usar integraciones. Sus datos se conservan.` : `@${user.username} loses access, including integrations. Their data is kept.`,
      revoke: es ? `@${user.username} tendrá que volver a iniciar sesión en todos sus dispositivos.` : `@${user.username} will have to sign in again on every device.`,
      promote: es ? `@${user.username} podrá ver este panel y gestionar cuentas.` : `@${user.username} will be able to open this panel and manage accounts.`,
      demote: es ? `@${user.username} dejará de ver este panel.` : `@${user.username} will no longer see this panel.`,
      reactivate: es ? `@${user.username} podrá volver a entrar.` : `@${user.username} will be able to sign in again.`,
    }[action];
    if (!(await confirm({ title: labels[action], description, action: labels[action], destructive: destructive(action) }))) return;
    setBusy(true);
    setMessage(undefined);
    try {
      await api("POST", `/api/admin/users/${user.id}`, { action });
      if (user.id === me?.id) { window.location.reload(); return; }
      setMessage({ text: es ? `Listo: ${labels[action].toLowerCase()} · @${user.username}` : `Done: ${labels[action].toLowerCase()} · @${user.username}` });
      if (action === "deleteOrphan" && page > 0 && data?.users.length === 1) setPage(page - 1);
      setRevision(n => n + 1);
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : String(err), error: true });
    } finally { setBusy(false); }
  }
  return <>
    <header className="adm-heading adm-page-title"><div><h1>{es ? "Usuarios" : "Users"}</h1>
      <p className="adm-caption">{es ? "Tareas y notas cuentan todo lo que la cuenta ve: sus proyectos, los compartidos y sus notas privadas. Sin papelera."
        : "Task and note counts include everything the account can see: its projects, shared ones and private notes. Trash excluded."}</p></div></header>
    <div className="adm-toolbar">
      <label className="adm-search"><Search size={16} /><input type="search" aria-label={es ? "Buscar usuarios" : "Search users"}
        placeholder={es ? "Buscar por usuario o email…" : "Search username or email…"}
        className="min-w-0 flex-1 bg-transparent" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} /></label>
      <div className="adm-segment adm-filters" role="group" aria-label={es ? "Tipo de cuenta" : "Account type"}>
        {filters.map(([key, label]) => <button key={key} aria-pressed={filter === key} onClick={() => { setFilter(key); setPage(0); }}>{label}</button>)}
      </div>
    </div>
    {selected.size > 0 && <div className="adm-bulkbar" role="toolbar" aria-label={es ? "Acciones para la selección" : "Selection actions"}>
      <div className="adm-bulkbar-text"><strong>{es ? `${selected.size} ${selected.size === 1 ? "seleccionada" : "seleccionadas"}` : `${selected.size} selected`}</strong>
        {activeGuests > 0 && <span className="adm-caption">{es
          ? `${activeGuests} ${activeGuests === 1 ? "es invitada activa" : "son invitadas activas"}: no admiten acciones hasta registrarse o quedar huérfanas.`
          : `${activeGuests} ${activeGuests === 1 ? "is an active guest" : "are active guests"}: no actions until they sign up or become orphaned.`}</span>}</div>
      <div className="flex flex-wrap gap-2">
        {bulkActions.map(action => {
          const count = [...selected.values()].filter(appliesTo[action]).length;
          return <Button key={action} size="sm" variant={action === "reactivate" || action === "revoke" ? "outline" : "destructive"} disabled={busy || count === 0}
            title={count === 0 ? (es ? "No aplica a ninguna cuenta seleccionada" : "Doesn't apply to any selected account") : undefined}
            onClick={() => void bulk(action)}>{bulkLabels[action]}{count > 0 && count !== selected.size && ` (${count})`}</Button>;
        })}
        <Button size="sm" variant="ghost" onClick={() => select([...selected.values()], false)}>{es ? "Deseleccionar" : "Clear"}</Button>
      </div>
    </div>}
    {message && <p role={message.error ? "alert" : "status"} className="adm-notice" data-error={message.error}>{message.text}</p>}
    {result?.error && <p role="alert">{result.error} <Button onClick={() => setRevision(revision + 1)}>{es ? "Reintentar" : "Retry"}</Button></p>}
    <div className="adm-card adm-table-wrap" aria-busy={!data}>
      <table className="adm-table">
        <thead><tr>
          <th scope="col" className="adm-check"><Checkbox aria-label={es ? "Seleccionar todas en esta página" : "Select all on this page"}
            disabled={!selectable.length || busy} checked={allSelected ? true : selected.size > 0 ? "indeterminate" : false}
            onCheckedChange={value => select(selectable, value === true)} className="size-4 shrink-0 rounded-[0.25rem]"><CheckboxIndicator /></Checkbox></th>
          <th scope="col">{es ? "Cuenta" : "Account"}</th>
          <th scope="col">{es ? "Rol" : "Role"}</th>
          <th scope="col">{es ? "Estado" : "Status"}</th>
          <th scope="col" className="adm-num">{es ? "Proyectos" : "Projects"}</th>
          <th scope="col" className="adm-num">{es ? "Tareas" : "Tasks"}</th>
          <th scope="col" className="adm-num">{es ? "Notas" : "Notes"}</th>
          <th scope="col">{es ? "Última actividad" : "Last active"}</th>
          <th scope="col">{es ? "Alta" : "Joined"}</th>
          <th scope="col"><span className="sr-only">{es ? "Acciones" : "Actions"}</span></th>
        </tr></thead>
        <tbody>
          {!data && !result?.error && <tr><td colSpan={10} className="adm-empty" role="status">{es ? "Cargando…" : "Loading…"}</td></tr>}
          {data?.users.length === 0 && <tr><td colSpan={10} className="adm-empty">{es ? "Ninguna cuenta coincide." : "No matching accounts."}</td></tr>}
          {data?.users.map(user => {
            const groups = actionsFor(user).filter(g => g.length);
            return <tr key={user.id} data-suspended={!!user.suspended} data-selected={selected.has(user.id)}>
              <td className="adm-check">{user.id !== me?.id && <Checkbox aria-label={(es ? "Seleccionar @" : "Select @") + user.username}
                disabled={busy} checked={selected.has(user.id)} onCheckedChange={value => select([user], value === true)} className="size-4 shrink-0 rounded-[0.25rem]"><CheckboxIndicator /></Checkbox>}</td>
              <AccountCells user={user} you={user.id === me?.id} />
              <td className="adm-num">{fmt(user.projectCount)}</td>
              <td className="adm-num">{fmt(user.taskCount)}</td>
              <td className="adm-num">{fmt(user.noteCount)}</td>
              <td className="adm-muted">{user.lastActiveAt ? formatRelativeTime(user.lastActiveAt, locale) : "—"}</td>
              <td className="adm-muted"><time dateTime={new Date(user.created_at).toISOString()}>{day.format(user.created_at)}</time></td>
              <td className="adm-actions">{groups.length > 0 && <Menu onAction={value => void change(user, value as UserAction)}>
                <MenuTrigger aria-label={(es ? "Acciones para @" : "Actions for @") + user.username} disabled={busy}
                  className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }))}><MoreHorizontal size={16} /></MenuTrigger>
                <MenuContent align="end" collisionPadding={8}>
                  {groups.map((group, i) => <Fragment key={i}>{i > 0 && <MenuSeparator />}{group.map(action => {
                    const Icon = icons[action];
                    return <MenuItem key={action} value={action} className={destructive(action) ? "text-destructive" : undefined}>
                      <MenuItemIcon><Icon /></MenuItemIcon>{labels[action]}</MenuItem>;
                  })}</Fragment>)}
                </MenuContent>
              </Menu>}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    {data && data.total > 0 && <div className="adm-pager">
      <span className="adm-caption">{es ? `${fmt(page * 10 + 1)}–${fmt(page * 10 + data.users.length)} de ${fmt(data.total)} cuentas`
        : `${fmt(page * 10 + 1)}–${fmt(page * 10 + data.users.length)} of ${fmt(data.total)} accounts`}</span>
      <div className="flex gap-2"><Button variant="outline" size="sm" disabled={!page} onClick={() => setPage(page - 1)}><ChevronLeft size={15} />{es ? "Anterior" : "Previous"}</Button>
        <Button variant="outline" size="sm" disabled={!data.more} onClick={() => setPage(page + 1)}>{es ? "Siguiente" : "Next"}<ChevronRight size={15} /></Button></div>
    </div>}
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
        <ol className="adm-card adm-audit">{result.data.entries.map(entry => <li key={entry.id} className="adm-audit-row">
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
