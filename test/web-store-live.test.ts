import assert from "node:assert/strict";
import { test } from "node:test";
import { World } from "./model/world.ts";

async function livePage() {
  const world = new World(0);
  const page = await world.open();
  await world.serveAll();
  assert.equal(page.api.getState().status, "live");
  return { world, page, api: page.api };
}

test("single and batch events discard stale tasks and only individual completions notify", async () => {
  const { world, api } = await livePage();
  void api.actions.addTask(1, "Tea");
  await world.serveAll();
  const [original] = world.server.liveTasks();
  assert.ok(original);
  const newer = { ...original, title: "Coffee", updatedAt: original.updatedAt + 1 };
  const done = { ...newer, done: true, completedBy: 2, updatedAt: newer.updatedAt + 1 };
  world.emit("tasks-batch", { projectId: 1, tasks: [newer, original] });
  world.emit("task", { task: original });
  assert.equal(api.getState().tasks.get(original.id)?.title, "Coffee");
  world.emit("task", { task: done });
  world.emit("task", { task: done });
  world.emit("tasks-batch", { projectId: 1, tasks: [newer] });
  assert.equal(api.getState().tasks.get(original.id)?.done, true);
  assert.equal(api.shownToasts().filter((toast) => toast.kind === "success").length, 1);
  world.emit("tasks-removed", { projectId: 1, taskIds: [original.id] });
  assert.equal(api.getState().tasks.size, 0);
  await world.serveAll();
});

test("project events preserve local order and last seen only moves forward", async () => {
  const { world, api } = await livePage();
  const project = api.getState().projects.get(1);
  assert.ok(project);
  world.emit("project", { project: { ...project, name: "Travel", position: 99 } });
  world.emit("project-seen", { projectId: 1, lastSeenAt: 20 });
  world.emit("project-seen", { projectId: 1, lastSeenAt: 5 });
  world.emit("prefs", { projectId: 1, prefs: { muted: true } });
  world.emit("presence", { userId: 9, online: true });
  assert.equal(api.getState().projects.get(1)?.position, project.position);
  assert.equal(api.getState().projects.get(1)?.name, "Travel");
  assert.equal(api.getState().lastSeen.get(1), 20);
  assert.ok(api.getState().prefs.get(1)?.muted);
  assert.ok(api.getState().onlineUsers.has(9));
  world.emit("presence", { userId: 9, online: false });
  world.emit("project-removed", { projectId: 1 });
  assert.equal(api.getState().projects.size, 0);
  assert.equal(api.getState().prefs.size, 0);
  assert.equal(api.getState().onlineUsers.size, 0);
});

test("a closed stream retries after a valid session check, unless a replacement connected first", async () => {
  for (const replace of [false, true]) {
    const { world, api, page } = await livePage();
    world.closeStream();
    assert.equal(api.getState().status, "connecting");
    await world.serveAll();
    if (replace) {
      page.docEvents.dispatchEvent(new Event("visibilitychange"));
      await world.settle();
      await world.serveAll();
    }
    await world.clock.advance(2999);
    assert.equal(api.getState().status, replace ? "live" : "connecting");
    await world.clock.advance(1);
    assert.equal(world.inFlight.filter((r) => r.path === "/api/state").length, replace ? 0 : 1);
    await world.serveAll();
    assert.equal(api.getState().status, "live");
  }
});

test("a late session check from a closed stream cannot sign out a replacement", async () => {
  const { world, api } = await livePage();
  world.closeStream();
  const probe = world.inFlight[0];
  assert.equal(probe?.path, "/api/state");
  probe.reply = { status: 401, body: {} };
  await world.goOnline();
  await world.serveAll();
  assert.equal(api.getState().phase, "ready");
  assert.equal(api.getState().status, "live");
});

test("the active stream signs out on 401 and ignores an older in-flight refresh", async () => {
  const { world, api, page } = await livePage();
  page.docEvents.dispatchEvent(new Event("visibilitychange"));
  await world.settle();
  assert.ok(world.process());
  world.closeStream();
  const probe = world.inFlight[1];
  assert.equal(probe?.path, "/api/state");
  probe.reply = { status: 401, body: {} };
  await world.respond(1);
  assert.equal(api.getState().phase, "signed-out");
  await world.respond(0);
  await world.clock.advance(3000);
  assert.equal(api.getState().phase, "signed-out");
  assert.equal(api.getState().user, null);
  assert.equal(world.inFlight.length, 0);
});

test("a form left open doesn't pass to another account that signed in from another tab", async () => {
  const { world, api, page } = await livePage();
  for (const [userId, kept] of [[1, true], [2, false]] as const) {
    api.actions.openImageComposer(1, new File(["x"], "mine.png", { type: "image/png" }));
    page.docEvents.dispatchEvent(new Event("visibilitychange"));
    await world.settle();
    const req = world.inFlight.find((sent) => sent.path === "/api/state");
    assert.ok(req);
    const snapshot = world.server.snapshot();
    req.reply = { status: 200, body: { ...snapshot, user: { ...snapshot.user, id: userId } } };
    await world.serveAll();
    assert.equal(api.getState().user?.id, userId);
    assert.equal(api.getState().imageComposer !== null, kept);
  }
});

test("resuming during reconnect waits for offline writes before fetching the snapshot", async () => {
  const { world, api, page } = await livePage();
  await world.goOffline();
  await api.actions.addTask(1, "Offline");
  await world.goOnline();
  assert.ok(world.inFlight.some((req) => req.method === "POST" && req.path.endsWith("/tasks")));
  page.docEvents.dispatchEvent(new Event("visibilitychange"));
  await world.settle();
  assert.ok(!world.inFlight.some((req) => req.path === "/api/state"));
  await world.serveAll();
  assert.equal(api.getState().pendingOps, 0);
  assert.equal(api.getState().tasks.size, 1);
  assert.equal(api.getState().tasks.get(1)?.title, "Offline");
});
