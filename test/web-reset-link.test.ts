import { test } from "node:test";
import assert from "node:assert/strict";
import { RESET_LINK_INVALID } from "../shared/types.ts";
import { isInvalidResetLink } from "../web/src/lib/reset-link.ts";
import { ApiRequestError } from "../web/src/lib/api.ts";

const EXPIRED = "This reset link has expired or was already used. Ask for a new one.";

test("the reset page knows a turned-down link by its code, whatever the message says", () => {
  // The message could be reworded or translated; the code is what counts.
  assert.equal(isInvalidResetLink(new ApiRequestError("Este enlace venció", 400, { error: "x", code: RESET_LINK_INVALID })), true);
  assert.equal(isInvalidResetLink(new ApiRequestError(EXPIRED, 400, { error: EXPIRED, code: RESET_LINK_INVALID })), true);
});

test("other failures on the reset page aren't taken for a turned-down link", () => {
  // A weak password is a 400 too.
  assert.equal(isInvalidResetLink(new ApiRequestError("New password must be at least 8 characters", 400, { error: "x" })), false);
  // A message that mentions a link, without the code, isn't enough.
  assert.equal(isInvalidResetLink(new ApiRequestError("The link could not be checked", 400, { error: "x" })), false);
  assert.equal(isInvalidResetLink(new ApiRequestError(EXPIRED, 429, { error: EXPIRED, code: RESET_LINK_INVALID })), false);
  assert.equal(isInvalidResetLink(new ApiRequestError(EXPIRED, 400, null)), false);
  assert.equal(isInvalidResetLink(new Error(EXPIRED)), false);
});
