import assert from "node:assert/strict";
import { test } from "node:test";
import type { Project } from "../shared/types.ts";
import {
  applyProfile,
  firstProjectId,
  normalizeTask,
  reorderProjectMap,
  snapshotEntities,
  withProject,
} from "../web/src/lib/store-entities.ts";
import { FakeServer } from "./model/fake-server.ts";

function project(id: number, position: number): Project {
  const [base] = new FakeServer().snapshot().projects;
  assert.ok(base);
  return { ...base, id, position };
}

test("legacy snapshots restore defaults and use numeric keys for profiles, preferences and last seen", () => {
  const state = snapshotEntities({
    user: { id: 1, username: "me", guest: false, defaultCompleted: "inline" },
    users: { 1: "old", 2: "former" },
    projects: [],
    prefs: { 7: { muted: true } },
    lastSeen: { 7: 345 },
  });
  assert.equal(state.user.startView, "last");
  assert.equal(state.users.get(1)?.username, "me");
  assert.deepEqual(state.users.get(2), { id: 2, username: "former", displayName: null, avatarVersion: null });
  assert.equal(state.prefs.get(7)?.muted, true);
  assert.equal(state.lastSeen.get(7), 345);
  assert.equal(state.notes.size + state.customViews.length + state.onlineUsers.size, 0);
  assert.equal(firstProjectId(state.projects), null);
  const old = {
    id: 1,
    projectId: 7,
    title: "Cached",
    done: false,
    position: 1,
    dueDate: null,
    assignedTo: null,
    noteId: null,
    createdBy: 1,
    completedBy: null,
    createdVia: null,
    completedVia: null,
    createdAt: 1,
    updatedAt: 1,
  };
  assert.deepEqual(normalizeTask(old), {
    ...old,
    dueTime: null,
    dueTz: null,
    priority: 0,
    recurrence: null,
    subtasks: [],
    reminders: [],
  });
});

test("a live profile edit updates memberships without copying private fields or changing the old snapshot", () => {
  const snap = new FakeServer().snapshot();
  const user = { ...snap.user, email: "private@example.org", username: "current" };
  const state = snapshotEntities({
    ...snap,
    user,
    projects: [project(1, 1), project(2, 2), { ...project(3, 3), members: [] }],
  });
  const publicProfile = { id: user.id, username: user.username, displayName: null, avatarVersion: null };
  assert.deepEqual(state.users.get(user.id), publicProfile);
  const updated = applyProfile(state, { ...user, displayName: "Alex" });
  assert.equal(updated.user?.email, user.email);
  assert.deepEqual(updated.users?.get(user.id), { ...publicProfile, displayName: "Alex" });
  for (const id of [1, 2]) {
    assert.deepEqual(updated.projects?.get(id)?.members, [{ ...publicProfile, displayName: "Alex" }]);
    assert.equal(state.projects.get(id)?.members[0]?.displayName, null);
  }
  assert.equal(updated.projects?.get(3), state.projects.get(3));
  assert.equal(state.users.get(user.id)?.displayName, null);
});

test("project order breaks ties by id, keeps omitted projects and survives a later server update", () => {
  const projects = [project(8, 20), project(5, 10), project(2, 10)];
  const state = snapshotEntities({ ...new FakeServer().snapshot(), projects });
  assert.deepEqual([...state.projects.keys()], [2, 5, 8]);
  const reordered = reorderProjectMap(state.projects, [8, 99, 2]);
  assert.deepEqual([...reordered.keys()], [8, 2, 5]);
  const updated = withProject(reordered, { ...project(8, 999), name: "Renamed" });
  assert.equal(firstProjectId(updated), 8);
  assert.equal(updated.get(8)?.position, 1024);
  assert.equal(updated.get(8)?.name, "Renamed");
  assert.equal(state.projects.get(8)?.position, 20);
  assert.deepEqual(
    projects.map((p) => p.id),
    [8, 5, 2],
  );
});
