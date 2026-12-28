import { RESET_LINK_INVALID } from "../../../shared/types.ts";

/**
 * A reset link the server turned down (unknown, expired, replaced or already used), told by the `code`
 * in its 400 body, not by its message. Takes the error as thrown by `api()` (an ApiRequestError).
 */
export function isInvalidResetLink(err: unknown): boolean {
  if (!(err instanceof Error) || !("status" in err) || err.status !== 400 || !("data" in err)) return false;
  const data: unknown = err.data;
  return typeof data === "object" && data !== null && "code" in data && data.code === RESET_LINK_INVALID;
}
