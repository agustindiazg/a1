import assert from "node:assert/strict";
import test from "node:test";
import type { Task } from "../shared/types.ts";
import { buildUpcomingPlan, calendarDays, shiftCalendarMonth, weekStart } from "../web/src/lib/upcoming-calendar.ts";

test("calendar uses Monday-starting weeks across months and years", () => {
  assert.equal(weekStart("2027-01-01"), "2026-12-28");
  assert.deepEqual(calendarDays("2027-01-03", false), [
    "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03",
  ]);
  assert.equal(shiftCalendarMonth("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftCalendarMonth("2027-01-31", -1), "2026-12-01");
});

test("month grid handles a leap day and a month that needs six weeks", () => {
  const february = calendarDays("2024-02-20", true);
  assert.equal(february.length, 35);
  assert.equal(february[0], "2024-01-29");
  assert.ok(february.includes("2024-02-29"));
  const august = calendarDays("2026-08-20", true);
  assert.equal(august.length, 42);
  assert.equal(august.at(-1), "2026-09-06");
});

test("plan excludes completed and archived tasks; only your or unassigned undated tasks are plannable", () => {
  type Fixture = Pick<Task, "done" | "projectId" | "dueDate" | "dueTime" | "priority" | "position" | "createdAt" | "assignedTo"> & { id: number };
  const task = (id: number, patch: Partial<Fixture> = {}): Fixture => ({
    id, projectId: 1, done: false, dueDate: null, dueTime: null, priority: 0, position: 0, createdAt: id, assignedTo: null, ...patch,
  });
  const today = "2026-12-12";
  const plan = buildUpcomingPlan([
    task(1, { dueDate: today }),
    task(2, { dueDate: today, dueTime: "09:00", assignedTo: 22, projectId: 2 }),
    task(3, { dueDate: today, dueTime: "09:00", priority: 2 }),
    task(4, { dueDate: today, done: true }),
    task(5, { dueDate: today, projectId: 3 }),
    task(6, { assignedTo: 11, priority: 2 }),
    task(7),
    task(8, { assignedTo: 22 }),
    task(9, { dueDate: "2026-12-11" }),
    task(10, { dueDate: "2026-12-10" }),
  ], new Set([1, 2]), today, 11);
  assert.deepEqual(plan.byDay.get(today)?.map((task) => task.id), [3, 2, 1]);
  assert.deepEqual(plan.overdue.map((task) => task.id), [10, 9]);
  assert.deepEqual(plan.undated.map((task) => task.id), [6, 7]);
});
