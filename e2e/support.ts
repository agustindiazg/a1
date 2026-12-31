// Shared fixtures: every test gets its own labeled account, signed in when asked, and deleted afterwards.
import { randomBytes } from "node:crypto";
import { expect, test as base, type APIRequestContext, type Locator, type Page } from "@playwright/test";

export type Account = { username: string; password: string };

const RUN = new Date().toISOString().slice(0, 10).replaceAll("-", "");

/** A throwaway account whose name says where it came from, so a leftover is easy to spot. */
function newAccount(): Account {
  return { username: `samwise_ui_${RUN}_${randomBytes(3).toString("hex")}`, password: `Ui-${randomBytes(9).toString("base64url")}` };
}

/** Every test comes from an address of its own, or the suite would reach the limits per IP. */
export const ownAddress = (username: string) => ({ "X-Forwarded-For": `test-${username}` });

/** Deletes the account (and with it its projects) whatever state the test left the browser in. */
async function deleteAccount(request: APIRequestContext, account: Account): Promise<void> {
  const login = await request.post("/api/login", { data: account, headers: ownAddress(account.username) });
  if (login.status() === 401) return; // never created, or already gone
  expect(login.ok(), `log in to clean up ${account.username}`).toBe(true);
  const res = await request.delete("/api/me", { data: { password: account.password } });
  expect(res.status(), `delete ${account.username}`).toBe(204);
}

type Fixtures = {
  /** A fresh account that exists only if the test creates it. */
  account: Account;
  /** The page, signed in as a fresh account (see `account`) with the app loaded on its first project. */
  signedInPage: Page;
};

export const test = base.extend<Fixtures>({
  // The local build checks the store's invariants (VITE_A1_INVARIANTS in playwright.config.ts) and
  // reports each break as an uncaught error "a1 invariant: …"; any such error fails the test.
  page: async ({ page }, use) => {
    const broken: string[] = [];
    page.on("pageerror", (err) => {
      if (err.message.startsWith("a1 invariant:")) broken.push(err.message);
    });
    await use(page);
    expect(broken, "store invariants held").toEqual([]);
  },
  account: async ({ request }, use) => {
    const account = newAccount();
    await use(account);
    await deleteAccount(request, account);
  },
  signedInPage: async ({ page, account }, use) => {
    const signup = await page.request.post("/api/signup", { data: account, headers: ownAddress(account.username) });
    expect(signup.status(), "sign up through the API").toBe(200);
    await page.goto("/");
    await expect(page).toHaveURL(/\/projects\/\d+$/);
    await expect(pageTitle(page)).toBeVisible();
    // Wait for the live connection: an edit made while it is still "connecting" can be queued as offline.
    await waitUntilLive(page);
    await use(page);
  },
});

export { expect };

export const newTaskBox = (page: Page) => page.getByRole("textbox", { name: "New task" });
/** The header's "Add" menu, which offers everything a project can hold. */
export async function addFromMenu(page: Page, kind: "Task" | "Note" | "Link" | "Image"): Promise<void> {
  await page.getByRole("main").getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("menuitem", { name: kind, exact: true }).click();
}

/** Opens the new-task form and returns its title. */
export async function openTaskBox(page: Page): Promise<Locator> {
  await addFromMenu(page, "Task");
  return newTaskBox(page);
}

/** Chooses one of a project's views: everything, or one kind of thing. */
export const chooseView = (page: Page, view: "All" | "Tasks" | "Images" | "Notes" | "Links") =>
  page.getByRole("group", { name: "View" }).getByRole("button", { name: view, exact: true }).click();

export const taskList = (page: Page) => page.getByRole("list", { name: "Tasks" });
export const sidebar = (page: Page) => page.getByRole("navigation", { name: "Projects" });
export const pageTitle = (page: Page) => page.getByRole("heading", { level: 1 });

/**
 * Types into the new-task form (quick-add syntax like "today" is parsed out of the title) and waits until the server has confirmed it. The row appears at once
 * (optimistically) but acting on it before the server answers queues the change as an offline write
 * that is only sent on the next reconnect, and until then the row can be in the list twice.
 */
export async function addTask(page: Page, typed: string, title = typed): Promise<void> {
  const created = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/projects\/\d+\/tasks$/.test(r.url()));
  const box = await openTaskBox(page);
  await box.fill(typed);
  await box.press("Enter");
  expect((await created).status()).toBe(201);
  await expect(taskCheckbox(page, title)).toHaveCount(1);
}

/** A task's checkbox in the main column (the details pane, outside it, has its own with the same name). */
export const taskCheckbox = (page: Page, title: string) => page.getByRole("main").getByRole("checkbox", { name: title, exact: true });

/**
 * Adds a subtask in the open details pane and waits for the server to confirm it. Until then the
 * subtask has a temporary id, and changing it in that window is rejected by the server.
 */
export async function addSubtask(details: Locator, page: Page, title: string): Promise<void> {
  const created = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/tasks\/\d+\/subtasks$/.test(r.url()));
  await details.getByRole("textbox", { name: "Add subtask…" }).fill(title);
  await details.getByRole("textbox", { name: "Add subtask…" }).press("Enter");
  expect((await created).status()).toBe(201);
  await expect(details.getByRole("region", { name: "Subtasks" }).getByRole("checkbox", { name: title })).toBeVisible();
}

/**
 * Reloads once the app has had time to save its offline copy (it does so 150ms after the last change
 * and a reload before that starts from the previous copy), then waits for the live connection.
 */
export async function reload(page: Page): Promise<void> {
  await page.waitForTimeout(500);
  await page.reload();
  await waitUntilLive(page);
}

/** The server's snapshot has loaded and the live connection is up (the sidebar badge says "Live"). */
export const waitUntilLive = (page: Page) => expect(page.getByRole("status").filter({ hasText: /^Live$/ })).toBeVisible();

/** Saves a drawn picture for each caption, the last one newest. */
export async function saveImages(page: Page, captions: string[], projectId: number | null): Promise<number[]> {
  const ids: number[] = [];
  for (const [i, caption] of captions.entries()) {
    const [width, height] = i % 2 ? [600, 900] : [1200, 800];
    const base64 = await page.evaluate<string>(`(() => {
      const canvas = Object.assign(document.createElement("canvas"), { width: ${width}, height: ${height} });
      const context = canvas.getContext("2d");
      context.fillStyle = "hsl(${i * 67} 60% 55%)";
      context.fillRect(0, 0, ${width}, ${height});
      return canvas.toDataURL("image/png").replace(/^.*,/, "");
    })()`);
    const bytes = Buffer.from(base64, "base64");
    const reserve = { contentType: "image/png", bytes: bytes.length, width, height, caption, projectId };
    const { image, upload } = await (await page.request.post("/api/images", { data: reserve })).json();
    expect((await fetch(upload.url, { method: "PUT", headers: upload.headers, body: bytes })).status).toBe(200);
    await page.request.post(`/api/images/${image.id}/complete`);
    ids.push(image.id);
  }
  return ids;
}
