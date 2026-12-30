// routeTargetOf and snapshotView replaced two branch chains in web/src/lib/store.ts. The golden file
// holds the OLD chains' answer for every input combination (generated before the change); the new
// functions must give the same answer for each one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { routeTargetOf, signedOutScreenFor, snapshotView, type ActiveView } from "../web/src/lib/view-route.ts";
import type { RouteTarget } from "../web/src/lib/router.ts";
import { START_VIEWS } from "../shared/types.ts";

const golden: { routeTargets: string; snapshotViews: string } = JSON.parse(
  readFileSync(new URL("./fixtures/view-route.golden.json", import.meta.url), "utf8"),
);

const VIEWS: ActiveView[] = [
  "projects", "project", "custom-view", "today", "upcoming", "all", "assigned", "search", "notes", "links", "note",
  "admin", "profile", "settings", "join", "oauth-authorize",
];
const ROUTES: RouteTarget[] = [
  { kind: "projects" }, { kind: "project", projectId: 4 }, { kind: "custom-view", viewId: 5 }, { kind: "today" },
  { kind: "upcoming" }, { kind: "all" }, { kind: "assigned" }, { kind: "search" }, { kind: "notes" }, { kind: "links" },
  { kind: "note", noteId: 6 }, { kind: "admin" }, { kind: "profile" }, { kind: "settings", section: "ai" },
  { kind: "join", token: "t" }, { kind: "oauth-authorize" }, { kind: "default" },
];

/** "kind" plus its fields in order, e.g. "project:4"; a settings target with no section is "settings:". */
function encode(t: RouteTarget): string {
  const fields = Object.entries(t).filter(([key]) => key !== "kind").map(([, value]) => String(value ?? ""));
  return [t.kind, ...fields].join(":");
}

test("routeTargetOf gives the old answer for every view and every missing id", () => {
  // Same loop order as the generator: view, note id, custom view id, project id, join token, section.
  const got = VIEWS.flatMap((view) =>
    [null, 6].flatMap((currentNoteId) =>
      [null, 5].flatMap((currentCustomViewId) =>
        [null, 4].flatMap((currentProjectId) =>
          [null, "", "t"].flatMap((joinToken) =>
            ([null, "ai"] as const).map((settingsSection) =>
              encode(routeTargetOf({ view, currentNoteId, currentCustomViewId, currentProjectId, joinToken, settingsSection })),
            ),
          ),
        ),
      ),
    ),
  );
  assert.equal(got.length, 768);
  assert.deepEqual(got, golden.routeTargets.split(" "));
});

test("snapshotView gives the old answer for every route, start view, flag and current view", () => {
  // Same loop order as the generator: route, start view, undo flag, super admin, current view, fallback.
  const got = ROUTES.flatMap((route) =>
    [null, ...START_VIEWS].flatMap((startView) =>
      [false, true].flatMap((undoCachedStart) =>
        [false, true].flatMap((superAdmin) =>
          VIEWS.flatMap((view) =>
            (["projects", "project"] as const).map((fallback) =>
              VIEWS.indexOf(snapshotView(route, view, { startView, undoCachedStart, superAdmin, fallback })).toString(36),
            ),
          ),
        ),
      ),
    ),
  );
  assert.equal(got.length, 10880);
  assert.equal(got.join(""), golden.snapshotViews);
});

test("signed-out visitors see the landing page only at / in a browser tab without an invite", () => {
  assert.equal(signedOutScreenFor("/", false, false), "landing");
  assert.equal(signedOutScreenFor("/", true, false), "login", "the installed app opens on the form");
  assert.equal(signedOutScreenFor("/", false, true), "login", "an invite link goes straight to the form");
  assert.equal(signedOutScreenFor("/login", false, false), "login");
  assert.equal(signedOutScreenFor("/signup", false, false), "signup");
  assert.equal(signedOutScreenFor("/signup/", true, true), "signup");
  assert.equal(signedOutScreenFor("/projects/4", false, false), "login", "a deep link signs in first");
  assert.equal(signedOutScreenFor("/join/abc", false, false), "login");
  assert.equal(signedOutScreenFor("/forgot-password", false, false), "forgot");
  assert.equal(signedOutScreenFor("/reset-password", true, false), "reset", "the emailed link opens the reset step, also in the installed app");
});

test("the Images view has its own URL, which a snapshot opens", () => {
  const nowhere = { currentNoteId: null, currentCustomViewId: null, currentProjectId: 4, joinToken: null, settingsSection: null };
  assert.deepEqual(routeTargetOf({ view: "images", ...nowhere }), { kind: "images" });
  const landing = { startView: null, undoCachedStart: false, superAdmin: false, fallback: "projects" } as const;
  assert.equal(snapshotView({ kind: "images" }, "today", landing), "images");
});
