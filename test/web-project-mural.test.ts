import assert from "node:assert/strict";
import { test } from "node:test";
import { muralLayout, nextTasks, noteColor, parseProjectView, projectViews, shownView, siteColor, siteOf, type ProjectKind } from "../web/src/lib/project-mural.ts";
import type { Task } from "../shared/types.ts";

const kinds = (...names: ProjectKind[]) => new Set(names);

test("a project offers the views of what it holds, once there are two kinds", () => {
  assert.deepEqual(projectViews(kinds()), []);
  assert.deepEqual(projectViews(kinds("tasks")), []);
  assert.deepEqual(projectViews(kinds("links", "tasks")), ["all", "tasks", "links"]);
  assert.deepEqual(projectViews(kinds("links", "notes", "images", "tasks")), ["all", "tasks", "images", "notes", "links"]);
});

test("it opens where it was left, in the mural the first time and in the list if it's only tasks", () => {
  assert.equal(shownView(null, kinds("tasks", "notes")), "all");
  assert.equal(shownView("tasks", kinds("tasks", "notes")), "tasks");
  assert.equal(shownView("images", kinds("tasks", "notes")), "all", "its last image is gone");
  assert.equal(shownView(null, kinds("tasks")), "tasks");
  assert.equal(shownView("all", kinds("tasks")), "tasks");
  assert.equal(shownView(null, kinds("notes")), "all");
  assert.equal(parseProjectView("images"), "images");
  assert.equal(parseProjectView("board"), null);
  assert.equal(parseProjectView(null), null);
});

test("the next tasks go by date, and then in the list's order", () => {
  const task = (title: string, position: number, dueDate: string | null = null): Task => ({
    id: position, projectId: 1, title, done: false, position, dueDate, dueTime: null, dueTz: null, priority: 0, recurrence: null, subtasks: [], reminders: [],
    assignedTo: null, noteId: null, createdBy: 1, completedBy: null, createdVia: null, completedVia: null, createdAt: 0, updatedAt: 0,
  });
  const open = [task("top", 9), task("later", 1, "2027-02-01"), task("second", 8), task("sooner", 2, "2027-01-02")];
  assert.deepEqual(nextTasks(open, 3).map((t) => t.title), ["sooner", "later", "top"]);
  assert.equal(open[0]?.title, "top", "the list itself isn't reordered");
});

test("a note keeps its color, and notes created in a row get different ones", () => {
  assert.equal(noteColor(12), noteColor(12));
  assert.equal(new Set([1, 2, 3, 4, 5, 6, 7].map(noteColor)).size, 7);
  assert.ok(noteColor(-3), "a note the server hasn't confirmed");
  assert.ok(Array.from({ length: 20 }, (_, id) => noteColor(id)).every((color) => color !== "gray"));
});

test("a link is known by its site", () => {
  assert.equal(siteOf("https://www.example.com/a?b"), "example.com");
  assert.equal(siteOf("https://docs.example.com"), "docs.example.com");
  assert.equal(siteColor("example.com"), siteColor("example.com"));
  assert.notEqual(siteColor("maps.google.com"), "gray");
});

// The same values as ios/A1Kit/Tests/A1KitTests/ProjectMuralTests.swift.
test("colors match the Apple apps", () => {
  assert.deepEqual([1, 2, 7, 12, -3].map(noteColor), ["orange", "yellow", "red", "purple", "green"]);
  assert.deepEqual(["example.com", "maps.google.com", "ikea.com", "pinterest.com"].map(siteColor), ["purple", "blue", "green", "purple"]);
});

test("each card goes where it ends up highest, without overlapping", () => {
  const box = (height: number, span = 1) => ({ span, height });
  const places = (boxes: ReturnType<typeof box>[], columns: number) => muralLayout(boxes, columns, 10).placed.map(({ column, top }) => [column, top]);
  assert.deepEqual(places([box(100, 2), box(50), box(80), box(30)], 2), [[0, 0], [0, 110], [1, 110], [0, 170]]);
  assert.equal(muralLayout([box(100, 2), box(50), box(80), box(30)], 2, 10).height, 200);
  assert.deepEqual(places([box(100, 2), box(50), box(80)], 3), [[0, 0], [2, 0], [2, 60]]);
  assert.deepEqual(muralLayout([box(40, 2)], 1, 10), { placed: [{ span: 1, height: 40, column: 0, top: 0 }], height: 40 }, "wider than the mural");
  assert.deepEqual(muralLayout([], 3, 10), { placed: [], height: 0 });
});
