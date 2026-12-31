// Moving and tidying the images of a Canvas, for HTTP and MCP.
import { isRecord } from "../shared/decode.ts";
import { BOARD_LAYER_MAX, BOARD_LIMIT, BOARD_MOVE_MAX, type BoardChange, type BoardPosition, type BoardResult } from "../shared/images.ts";
import { tx } from "./db.ts";
import { HttpError } from "./http.ts";
import { boardRows, cornerOf, inColumns, putOnBoard, topOf, type BoardRow } from "./image-board.ts";
import { requireContainer, type ImageActor } from "./images.ts";
import { memberIds } from "./projects.ts";

/** Without `z` the image goes above the others. */
type Move = { id: number; x: number; y: number; z: number | null };

function parseCoordinate(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > BOARD_LIMIT) {
    throw new HttpError(400, `${field} must be a number from -${BOARD_LIMIT} to ${BOARD_LIMIT}`);
  }
  return Math.round(value);
}

function parseId(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new HttpError(400, "Image ids must be positive integers");
  return value;
}

function parseLayer(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > BOARD_LAYER_MAX) {
    throw new HttpError(400, `z must be an integer from 1 to ${BOARD_LAYER_MAX}`);
  }
  return value;
}

function parseMove(value: unknown): Move {
  if (!isRecord(value)) throw new HttpError(400, "Each image must be { id, x, y }");
  return { id: parseId(value["id"]), x: parseCoordinate(value["x"], "x"), y: parseCoordinate(value["y"], "y"), z: parseLayer(value["z"]) };
}

function parseList<T extends { id: number } | number>(value: unknown, field: string, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > BOARD_MOVE_MAX) {
    throw new HttpError(400, `${field} must be a list of 1 to ${BOARD_MOVE_MAX}`);
  }
  const items = value.map((item: unknown) => parse(item));
  const ids = items.map((item) => (typeof item === "number" ? item : item.id));
  if (new Set(ids).size !== ids.length) throw new HttpError(400, `${field} can't repeat an image`);
  return items;
}

const positionOf = (row: BoardRow): BoardPosition => ({ id: row.id, x: row.board_x, y: row.board_y, z: row.board_z });

/** Without one it goes above all. */
const layerOf = (move: Move) => move.z ?? BOARD_LAYER_MAX + 1;

type SendTo = (userIds: number[], event: "image-board", data: BoardChange) => void;

export class ImageBoardService {
  private readonly sendTo: SendTo;
  constructor(sendTo: SendTo) {
    this.sendTo = sendTo;
  }

  /** Moves images to where they were dropped. All or none. */
  move(actor: ImageActor, projectId: number | null, images: unknown): BoardResult {
    const moves = parseList(images, "images", parseMove);
    return this.change(actor, projectId, (rows, place) => {
      const byId = new Map(rows.map((row) => [row.id, row]));
      if (!moves.every((move) => byId.has(move.id))) throw new HttpError(404, "Image not found");
      const highest = topOf(place);
      let top = Math.min(highest, BOARD_LAYER_MAX - moves.length);
      // A layer higher than all only means on top, or one huge number would leave no room above it.
      const rising = moves.filter(({ z }) => z === null || z > highest).sort((a, b) => layerOf(a) - layerOf(b));
      const raised = new Map(rising.map((move) => [move.id, ++top]));
      return moves.map((move) => ({ ...move, z: raised.get(move.id) ?? move.z ?? highest }));
    });
  }

  /** Lines up all the images, or only some, in even columns and newest first, from where their top left corner is. */
  arrange(actor: ImageActor, projectId: number | null, imageIds: unknown): BoardResult {
    const ids = imageIds === undefined || imageIds === null ? null : new Set(parseList(imageIds, "imageIds", parseId));
    return this.change(actor, projectId, (rows) => {
      const chosen = rows.filter((row) => ids?.has(row.id) ?? true);
      if (ids && chosen.length < ids.size) throw new HttpError(404, "Image not found");
      return inColumns(chosen, cornerOf(chosen)).map(({ image, x, y }) => ({ id: image.id, x, y, z: image.board_z }));
    });
  }

  private change(
    actor: ImageActor,
    projectId: number | null,
    decide: (rows: BoardRow[], place: { project_id: number | null; owner_id: number | null }) => BoardPosition[],
  ): BoardResult {
    requireContainer(actor, projectId);
    const place = { project_id: projectId, owner_id: projectId === null ? actor.id : null };
    const result = tx(() => {
      const rows = boardRows(place);
      const positions = decide(rows, place);
      positions.forEach(putOnBoard);
      const changed = new Set(positions.map((position) => position.id));
      return { positions, previous: rows.filter((row) => changed.has(row.id)).map(positionOf) };
    });
    if (result.positions.length > 0) {
      this.sendTo(projectId === null ? [actor.id] : memberIds(projectId), "image-board", { projectId, positions: result.positions });
    }
    return { projectId, ...result };
  }
}
