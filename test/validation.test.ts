import assert from "node:assert/strict";
import { test } from "node:test";
import { HttpError } from "../server/http.ts";
import {
  parseDisplayName,
  parseDueDate,
  parseEmail,
  parseNoteEdits,
  parseNoteMarkdown,
  parseReminderInputs,
  parseTags,
} from "../server/validation.ts";
import { DISPLAY_NAME_MAX, NOTE_BODY_MAX_BYTES } from "../shared/types.ts";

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

test("note bodies and edits normalize newlines alike and enforce the UTF-8 byte limit", () => {
  const body = "a\r\nb\rc";
  assert.equal(parseNoteMarkdown(body, "body"), "a\nb\nc");
  assert.deepEqual(parseNoteEdits([{ oldText: body, newText: "x\r" }]), [{ oldText: "a\nb\nc", newText: "x\n" }]);
  assert.throws(
    () => parseNoteMarkdown("é".repeat(NOTE_BODY_MAX_BYTES / 2 + 1), "body"),
    (err: unknown) => err instanceof HttpError && err.status === 413,
  );
  assert.throws(() => parseNoteEdits([{ oldText: "x" }]), badRequest("edits[0] needs oldText and newText strings"));
});

test("tag labels retain the first spelling after trimming and deduplication", () => {
  assert.deepEqual(parseTags([" Work ", "work", "Home"]), ["Work", "Home"]);
});
