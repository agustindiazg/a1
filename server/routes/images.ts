import { HttpError, json, readJson, redirectToFile } from "../http.ts";
import type { BoardResult, ImageBoardService } from "../image-board-service.ts";
import { imagesVisibleTo, toSavedImage, type ImageChange, type ImageService } from "../images.ts";
import type { BoardChange } from "../../shared/images.ts";
import { route } from "../router.ts";
import { parseOptionalId } from "../validation.ts";

export function registerImageRoutes(images: ImageService): void {
  route(
    "GET",
    "/api/images",
    (_req, res, { user }) => {
      json(res, 200, imagesVisibleTo(user).map(toSavedImage), { "Cache-Control": "no-store" });
    },
    { scope: "read" },
  );

  route(
    "POST",
    "/api/images",
    async (req, res, { user }) => {
      // The answer holds a signed upload URL.
      json(res, 201, images.create(user, await readJson(req)), { "Cache-Control": "no-store" });
    },
    { scope: "notes:write" },
  );

  route(
    "POST",
    "/api/images/:id/complete",
    async (_req, res, { user, params }) => {
      json(res, 200, await images.complete(user, Number(params["id"])));
    },
    { scope: "notes:write" },
  );

  route(
    "GET",
    "/api/images/:id/file",
    (_req, res, { user, params }) => redirectToFile(res, images.fileUrl(user, Number(params["id"]))),
    { scope: "read" },
  );

  route(
    "GET",
    "/api/images/:id/thumbnail",
    (_req, res, { user, params }) => redirectToFile(res, images.thumbnailUrl(user, Number(params["id"]))),
    { scope: "read" },
  );

  route(
    "PATCH",
    "/api/images/:id",
    async (req, res, { user, params }) => {
      const body = await readJson(req);
      const change: ImageChange = {};
      if (body["projectId"] !== undefined) change.projectId = parseOptionalId(body["projectId"], "projectId");
      if (body["caption"] !== undefined) change.caption = body["caption"];
      if (body["sourceUrl"] !== undefined) change.sourceUrl = body["sourceUrl"];
      if (Object.keys(change).length === 0) throw new HttpError(400, "Send projectId, caption or sourceUrl");
      json(res, 200, toSavedImage(images.change(user, Number(params["id"]), change)));
    },
    { scope: "notes:write" },
  );

  route(
    "DELETE",
    "/api/images/:id",
    (_req, res, { user, params }) => {
      images.trash(user, Number(params["id"]));
      json(res, 200, { ok: true });
    },
    { scope: "notes:write" },
  );

  route(
    "POST",
    "/api/images/:id/restore",
    (_req, res, { user, params }) => {
      json(res, 200, toSavedImage(images.restore(user, Number(params["id"]))));
    },
    { scope: "notes:write" },
  );
}

export function registerImageBoardRoutes(board: ImageBoardService): void {
  const changed = ({ projectId, positions }: BoardResult): BoardChange => ({ projectId, positions });

  route(
    "POST",
    "/api/image-board/move",
    async (req, res, { user }) => {
      const body = await readJson(req);
      json(res, 200, changed(board.move(user, parseOptionalId(body["projectId"], "projectId"), body["images"])));
    },
    { scope: "notes:write" },
  );

  route(
    "POST",
    "/api/image-board/arrange",
    async (req, res, { user }) => {
      const body = await readJson(req);
      json(res, 200, changed(board.arrange(user, parseOptionalId(body["projectId"], "projectId"), body["imageIds"])));
    },
    { scope: "notes:write" },
  );
}
