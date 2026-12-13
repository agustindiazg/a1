import { VIEW_NAME_MAX, VIEW_PROJECTS_MAX, VIEWS_MAX, type CustomView, type ProjectCover } from "../../shared/types.ts";
import { all, db, isProjectMember, one, tx } from "../db.ts";
import { parseCover, parseIcon, text } from "../validation.ts";
import { HttpError, json, readJson } from "../http.ts";
import { sessionRoute, type SessionUser } from "../router.ts";

type ViewRow = {
  id: number;
  user_id: number;
  name: string;
  icon: string | null;
  cover: ProjectCover | null;
  project_ids: string;
  position: number;
  created_at: number;
};

const qViews = {
  byUser: db.prepare("SELECT * FROM views WHERE user_id = ? ORDER BY position, id"),
  byId: db.prepare("SELECT * FROM views WHERE id = ? AND user_id = ?"),
  count: db.prepare("SELECT COUNT(*) AS n FROM views WHERE user_id = ?"),
  lastPosition: db.prepare("SELECT MAX(position) AS p FROM views WHERE user_id = ?"),
  insert: db.prepare(
    "INSERT INTO views (user_id, name, icon, cover, project_ids, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *",
  ),
  update: db.prepare("UPDATE views SET name = ?, icon = ?, cover = ?, project_ids = ? WHERE id = ? RETURNING *"),
  setPosition: db.prepare("UPDATE views SET position = ? WHERE id = ? AND user_id = ?"),
  remove: db.prepare("DELETE FROM views WHERE id = ?"),
};

/** A view as its owner sees it: only the projects they still belong to. */
function toCustomView(row: ViewRow): CustomView {
  const parsed: unknown = JSON.parse(row.project_ids);
  if (!Array.isArray(parsed)) throw new Error("Invalid stored view projects");
  const ids = parsed.filter((id): id is number => typeof id === "number" && isProjectMember(id, row.user_id));
  return {
    id: row.id,
    name: row.name,
    icon: row.icon,
    cover: row.cover ?? null,
    projectIds: ids,
    position: row.position,
    createdAt: row.created_at,
  };
}

export function viewsOf(userId: number): CustomView[] {
  return all<ViewRow>(qViews.byUser, userId).map(toCustomView);
}

function requireView(user: SessionUser, id: number): ViewRow {
  const row = one<ViewRow>(qViews.byId, id, user.id);
  if (!row) throw new HttpError(404, "View not found");
  return row;
}

/** 1–VIEW_PROJECTS_MAX distinct projects the user belongs to, in the order given. */
function parseViewProjects(user: SessionUser, value: unknown): number[] {
  if (!Array.isArray(value) || value.length === 0) throw new HttpError(400, "Choose at least one project");
  const ids = new Set<unknown>(value);
  const projects: number[] = [];
  if (ids.size > VIEW_PROJECTS_MAX) throw new HttpError(400, `A view can join at most ${VIEW_PROJECTS_MAX} projects`);
  for (const id of ids) {
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0)
      throw new HttpError(400, "projectIds must be project ids");
    if (!isProjectMember(id, user.id)) throw new HttpError(404, "Project not found");
    projects.push(id);
  }
  return projects;
}

export function registerViewRoutes(notify: (userId: number, views: CustomView[]) => void): void {
  function sendViews(userId: number): void {
    notify(userId, viewsOf(userId));
  }

  sessionRoute("GET", "/api/views", (_req, res, { user }) => {
    json(res, 200, viewsOf(user.id), { "Cache-Control": "no-store" });
  });

  sessionRoute("POST", "/api/views", async (req, res, { user }) => {
    const body = await readJson(req);
    const name = text(body["name"], "name", VIEW_NAME_MAX);
    const icon = body["icon"] === undefined ? null : parseIcon(body["icon"]);
    const cover = body["cover"] === undefined ? null : parseCover(body["cover"]);
    const projectIds = parseViewProjects(user, body["projectIds"]);
    if ((one<{ n: number }>(qViews.count, user.id)?.n ?? 0) >= VIEWS_MAX)
      throw new HttpError(400, `You can have at most ${VIEWS_MAX} views`);
    const position = (one<{ p: number | null }>(qViews.lastPosition, user.id)?.p ?? 0) + 1;
    const row = one<ViewRow>(
      qViews.insert,
      user.id,
      name,
      icon,
      cover,
      JSON.stringify(projectIds),
      position,
      Date.now(),
    );
    if (!row) throw new Error("Missing saved view");
    sendViews(user.id);
    json(res, 201, toCustomView(row));
  });

  sessionRoute("PATCH", "/api/views/:id", async (req, res, { user, params }) => {
    const body = await readJson(req);
    const before = requireView(user, Number(params["id"]));
    const name = body["name"] === undefined ? before.name : text(body["name"], "name", VIEW_NAME_MAX);
    const icon = body["icon"] === undefined ? before.icon : parseIcon(body["icon"]);
    const cover = body["cover"] === undefined ? before.cover : parseCover(body["cover"]);
    const projectIds = body["projectIds"] === undefined ? null : parseViewProjects(user, body["projectIds"]);
    const row = one<ViewRow>(
      qViews.update,
      name,
      icon,
      cover,
      projectIds ? JSON.stringify(projectIds) : before.project_ids,
      before.id,
    );
    if (!row) throw new Error("Missing saved view");
    sendViews(user.id);
    json(res, 200, toCustomView(row));
  });

  /** body: { viewIds: number[] } — the user's views in their new order. */
  sessionRoute("PATCH", "/api/views/order", async (req, res, { user }) => {
    const body = await readJson(req);
    if (!Array.isArray(body["viewIds"])) throw new HttpError(400, "viewIds is required");
    const ids = body["viewIds"].map(Number);
    if (ids.some((id) => !Number.isInteger(id))) throw new HttpError(400, "Invalid viewId");
    tx(() => ids.forEach((id, i) => qViews.setPosition.run(i + 1, id, user.id)));
    sendViews(user.id);
    json(res, 200, viewsOf(user.id));
  });

  sessionRoute("DELETE", "/api/views/:id", (_req, res, { user, params }) => {
    const row = requireView(user, Number(params["id"]));
    qViews.remove.run(row.id);
    sendViews(user.id);
    json(res, 200, { ok: true });
  });
}
