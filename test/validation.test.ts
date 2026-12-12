import assert from "node:assert/strict";
import { test } from "node:test";
import { HttpError } from "../server/http.ts";
import { parseDisplayName, parseDueDate, parseEmail, parseReminderInputs } from "../server/validation.ts";
import { DISPLAY_NAME_MAX } from "../shared/types.ts";

function badRequest(message: string) {
  return (err: unknown) => err instanceof HttpError && err.status === 400 && err.message === message;
}

test("task dates distinguish a malformed date from a nonexistent calendar day", () => {
  assert.equal(parseDueDate(""), null);
  assert.equal(parseDueDate("2028-02-29"), "2028-02-29");
  assert.throws(() => parseDueDate("2027-02-29"), badRequest("Invalid calendar date"));
  assert.throws(() => parseDueDate("2027-2-28"), badRequest("dueDate must be YYYY-MM-DD or null"));
});

test("reminder input keeps explicit null distinct from an omitted offset", () => {
  assert.deepEqual(
    parseReminderInputs([{}, { offsetMinutes: null, remindAt: 3.6 }, { offsetMinutes: "43200" }, { remindAt: 12 }]),
    [{ offsetMinutes: 0 }, { offsetMinutes: null, remindAt: 4 }, { offsetMinutes: 43200 }, { remindAt: 12 }],
  );
  for (const offsetMinutes of [-1, 1.5, 43201]) {
    assert.throws(
      () => parseReminderInputs([{ offsetMinutes }]),
      badRequest("reminder.offsetMinutes must be an integer between 0 and 43200"),
    );
  }
});

test("display names count code points, reject embedded controls and keep email normalization separate", () => {
  const name = "🌱".repeat(DISPLAY_NAME_MAX);
  assert.equal(parseDisplayName(` ${name} `), name);
  assert.throws(
    () => parseDisplayName(name + "a"),
    badRequest(`Display name must be at most ${DISPLAY_NAME_MAX} characters`),
  );
  for (const character of ["\u0000", "\u001f", "\u007f"]) {
    assert.throws(
      () => parseDisplayName(`a${character}b`),
      badRequest("Display name can't contain control characters"),
    );
  }
  assert.equal(parseEmail(" Ana@Example.COM "), "ana@example.com");
  assert.throws(() => parseEmail("ana@.example"), badRequest("That doesn't look like an email address"));
});
