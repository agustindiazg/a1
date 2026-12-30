// Rows made on this device (a task or subtask just added) have a temporary id until the server answers.
// These tests hold the server's answer back for a second and a half to act in that window.
import type { Page } from "@playwright/test";
import { expect, newTaskBox, openTaskBox, reload, taskCheckbox, taskList, test, waitUntilLive } from "./support.ts";

const SLOW_MS = 1500;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Delays the server seeing a POST to `url` (the row is created only after the delay). */
async function delayRequest(page: Page, url: RegExp): Promise<void> {
  await page.route(url, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await sleep(SLOW_MS);
    return route.continue().catch(() => {});
  });
}

/** Delays only the answer: the server creates the row at once (and tells other devices), the page hears back later. */
async function delayResponse(page: Page, url: RegExp): Promise<void> {
  await page.route(url, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    await sleep(SLOW_MS);
    return route.fulfill({ response }).catch(() => {});
  });
}

const liveBadge = (page: Page) => page.getByRole("status").filter({ hasText: /Live|Offline|Reconnecting|Syncing/ }).first();

test("a task whose answer is still on its way does not come back as a ghost after a reload", async ({ signedInPage: page }) => {
  await delayResponse(page, /\/api\/projects\/\d+\/tasks$/);
  await (await openTaskBox(page)).fill("Ghost me");
  await newTaskBox(page).press("Enter");
  // (The server told this device about the task before answering, so the row may be listed twice for now.)
  await expect(taskCheckbox(page, "Ghost me").first()).toBeVisible();
  // The app has saved its offline copy with the unconfirmed row in it; reload before the answer arrives.
  await reload(page);
  await page.unroute(/\/api\/projects\/\d+\/tasks$/);

  // The server has the task once, so the list must too (the same on every later reload).
  await expect(taskCheckbox(page, "Ghost me")).toHaveCount(1);
  await reload(page);
  await expect(taskCheckbox(page, "Ghost me")).toHaveCount(1);
  await expect(taskList(page).getByRole("checkbox")).toHaveCount(1);
});

test("checking a task before the server has confirmed it is sent once it is, with no offline badge", async ({ signedInPage: page }) => {
  await delayRequest(page, /\/api\/projects\/\d+\/tasks$/);
  await (await openTaskBox(page)).fill("Plan trip");
  await newTaskBox(page).press("Enter");
  await taskCheckbox(page, "Plan trip").check();
  await expect(taskCheckbox(page, "Plan trip")).toBeChecked();

  // Not a lost connection: nothing may be parked as an offline write.
  await expect(liveBadge(page)).not.toHaveText(/Offline/);
  await expect(liveBadge(page)).toHaveText("Live");
  await expect(taskCheckbox(page, "Plan trip")).toBeChecked();

  await page.unroute(/\/api\/projects\/\d+\/tasks$/);
  await reload(page);
  await expect(taskCheckbox(page, "Plan trip")).toBeChecked();
});

test("a subtask checked before the server has confirmed it is saved, and completes its task", async ({ signedInPage: page }) => {
  await (await openTaskBox(page)).fill("Pack");
  await newTaskBox(page).press("Enter");
  await expect(taskCheckbox(page, "Pack")).toHaveCount(1);
  await waitUntilLive(page);
  await taskList(page).getByRole("button", { name: "Pack", exact: true }).click();

  const details = page.getByRole("complementary", { name: "Details" });
  await delayRequest(page, /\/api\/tasks\/\d+\/subtasks$/);
  await details.getByRole("textbox", { name: "Add subtask…" }).fill("Passport");
  await details.getByRole("textbox", { name: "Add subtask…" }).press("Enter");
  const subtask = details.getByRole("region", { name: "Subtasks" }).getByRole("checkbox", { name: "Passport" });
  await subtask.check();

  // It was the only subtask, so once the server has both, the task is done too.
  await expect(taskCheckbox(page, "Pack")).toBeChecked();
  await expect(subtask).toBeChecked();
  await expect(page.getByRole("alert").filter({ hasText: /not found/i })).toHaveCount(0);

  await page.unroute(/\/api\/tasks\/\d+\/subtasks$/);
  await reload(page);
  await expect(taskCheckbox(page, "Pack")).toBeChecked();
  await expect(taskList(page).getByRole("button", { name: "1/1", exact: true })).toBeVisible();
});
