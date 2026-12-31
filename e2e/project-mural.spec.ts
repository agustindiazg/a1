// A project's page: a mural with everything in it, a view for each kind of thing, and a plain list while it only has tasks.
import type { Page } from "@playwright/test";
import { addTask, chooseView, expect, ownAddress, pageTitle, reload, sidebar, taskCheckbox, taskList, test, waitUntilLive } from "./support.ts";

const projectOf = (page: Page) => Number(page.url().split("/").pop());
const views = (page: Page) => page.getByRole("group", { name: "View" }).getByRole("button");

async function fill(page: Page, { tasks = [], notes = [], links = [] }: { tasks?: object[]; notes?: object[]; links?: object[] }) {
  const projectId = projectOf(page);
  const add = async (url: string, data: object) => expect((await page.request.post(url, { data: { projectId, ...data } })).ok()).toBe(true);
  for (const note of notes) await add("/api/notes", note);
  for (const link of links) await add("/api/links", link);
  // Last: a project that starts with only tasks stays a list.
  for (const task of tasks) await add(`/api/projects/${projectId}/tasks`, task);
}

test("the mural shows what comes next and the rest, and each project opens in the view it was left in", async ({ signedInPage: page }) => {
  await fill(page, {
    tasks: [{ title: "Someday" }, { title: "Later", dueDate: "2090-02-01" }, { title: "Loose" }, { title: "Sooner", dueDate: "2090-01-01" }],
    notes: [{ title: "Budget", body: "- [x] Measure\n- [ ] Quote" }],
    links: [{ url: "https://www.example.com/lamp", title: "Lamp" }],
  });
  await reload(page);
  const main = page.getByRole("main");
  await expect(views(page)).toHaveText(["All", "Tasks", "Notes", "Links"]);
  await expect(views(page).first()).toHaveAttribute("aria-pressed", "true");
  const tasks = main.getByRole("region", { name: "Tasks" });
  await expect(tasks.getByRole("checkbox")).toHaveCount(3);
  await expect(tasks.getByRole("listitem").first()).toContainText("Sooner");
  await expect(tasks.getByRole("listitem").nth(1)).toContainText("Later");
  await expect(main.getByRole("article").filter({ hasText: "Budget" })).toContainText("1 of 2 done");

  // A task opens beside the mural, and checking it brings in the next one.
  await tasks.getByRole("button", { name: "Sooner" }).click();
  await expect(page.getByRole("complementary", { name: "Details" })).toBeVisible();
  await expect(tasks).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tasks.getByRole("listitem").first()).toBeFocused(); // closing it gives the focus back
  await page.keyboard.press("Tab");
  await expect(taskCheckbox(page, "Sooner")).toBeFocused();
  await page.keyboard.press("Space"); // crossed out for a moment, in case it was a mistake
  await expect(taskCheckbox(page, "Sooner")).toBeChecked();
  await expect(taskCheckbox(page, "Sooner")).toHaveCount(0);
  await expect(tasks.getByRole("listitem").first()).toBeFocused();
  await expect(tasks.getByRole("checkbox")).toHaveCount(3);

  await tasks.getByRole("button", { name: "See all (4)" }).click();
  await expect(main.getByRole("button", { name: "Sort" })).toBeVisible();
  await expect(main.getByRole("article")).toHaveCount(0);
  await reload(page);
  await expect(views(page).nth(1)).toHaveAttribute("aria-pressed", "true");
  await chooseView(page, "Notes");
  await expect(main.getByRole("article")).toHaveCount(1);
  await sidebar(page).getByRole("button", { name: "Links" }).click();
  await sidebar(page).getByRole("button", { name: "My tasks" }).first().click();
  await expect(main.getByRole("article")).toHaveText(/Budget/);
});

test("with only tasks it is a list that offers the rest, and stays one when it gets a note", async ({ signedInPage: page }) => {
  await addTask(page, "Milk");
  const more = page.getByRole("group", { name: "Also add" });
  await expect(more.getByRole("button")).toHaveText(["Note", "Link", "Image"]);
  await expect(views(page)).toHaveCount(0);
  await expect(taskList(page)).toBeVisible();
  await more.getByRole("button", { name: "Link" }).click();
  const form = page.getByRole("dialog", { name: "New link" });
  await form.getByLabel("URL").fill("https://example.com/");
  await form.getByRole("button", { name: "Save link" }).click();
  await expect(views(page)).toHaveText(["All", "Tasks", "Links"]);
  await expect(more).toHaveCount(0);
  await reload(page);
  await expect(views(page).nth(1)).toHaveAttribute("aria-pressed", "true");
});

test("a project first opened after its links changed elsewhere doesn't stay a list", async ({ signedInPage: page }) => {
  const { id: projectId } = await (await page.request.post("/api/projects", { data: { name: "Kitchen" } })).json();
  await page.request.post(`/api/projects/${projectId}/tasks`, { data: { title: "Paint" } });
  const loaded = page.waitForResponse((res) => res.url().endsWith("/api/links"));
  await reload(page);
  await loaded;
  await sidebar(page).getByRole("button", { name: "Today" }).first().click();
  // No screen is showing links, so the ones it loaded before are now old.
  await page.request.post("/api/links", { data: { projectId, url: "https://example.com/sink" } });
  await sidebar(page).getByRole("button", { name: /^Kitchen/ }).click();
  await expect(views(page)).toHaveText(["All", "Tasks", "Links"]);
  await expect(views(page).first()).toHaveAttribute("aria-pressed", "true");
});

test("a project isn't kept as a list by an answer from before its first link", async ({ signedInPage: page }) => {
  const { id: projectId } = await (await page.request.post("/api/projects", { data: { name: "Kitchen" } })).json();
  await page.request.post(`/api/projects/${projectId}/tasks`, { data: { title: "Paint" } });
  // Holds the images, and the links once there is one.
  let releaseImages = () => {};
  let releaseLinks = () => {};
  const imagesHeld = new Promise<void>((resolve) => { releaseImages = resolve; });
  const linksHeld = new Promise<void>((resolve) => { releaseLinks = resolve; });
  let added = false;
  await page.route("**/api/images", async (route) => { await imagesHeld; await route.continue(); });
  await page.route("**/api/links", async (route) => { if (added) await linksHeld; await route.continue(); });
  await page.goto(`/projects/${projectId}`);
  await waitUntilLive(page);
  await expect(taskCheckbox(page, "Paint")).toBeVisible();
  added = true;
  const asked = page.waitForRequest((req) => req.url().endsWith("/api/links"));
  await page.request.post("/api/links", { data: { projectId, url: "https://example.com/sink" } });
  await asked;
  const images = page.waitForResponse((res) => res.url().endsWith("/api/images"));
  releaseImages();
  await images;
  await expect(page.getByRole("group", { name: "Also add" })).toBeVisible();
  releaseLinks();
  await expect(views(page).first()).toHaveAttribute("aria-pressed", "true");
});

test("on a phone, a task found in the search is shown in its project's list", async ({ signedInPage: page, browser }) => {
  await fill(page, { notes: [{ title: "Plan" }], tasks: [1, 2, 3].map((n) => ({ title: `Due ${n}`, dueDate: `2090-01-0${n}` })) });
  await fill(page, { tasks: [{ title: "Oldest" }] });
  const phone = await browser.newContext({ storageState: await page.context().storageState(), hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const screen = await phone.newPage();
  await screen.goto(page.url());
  await expect(screen.getByRole("main").getByRole("article")).toHaveCount(1);
  await screen.goto("/search");
  await screen.getByRole("searchbox", { name: "Search" }).fill("Oldest");
  await screen.getByRole("main").getByRole("button", { name: /Oldest/ }).first().tap();
  const row = screen.getByRole("main").getByRole("listitem").filter({ hasText: "Oldest" });
  await expect(row).toBeInViewport();
  await expect(row).toBeFocused();
  await phone.close();
});

test("a tag filters the mural, and a task found in the search is shown in the list", async ({ signedInPage: page }) => {
  await fill(page, {
    tasks: [{ title: "Oldest" }, { title: "One" }, { title: "Two" }, { title: "Three" }],
    notes: [{ title: "Plan", tags: ["home"] }, { title: "Other" }],
  });
  await reload(page);
  const main = page.getByRole("main");
  await expect(main.getByRole("article")).toHaveCount(2);
  await main.getByRole("button", { name: "Filter by tag" }).click();
  await page.getByRole("menuitem", { name: "home" }).or(page.getByRole("menuitemcheckbox", { name: "home" })).or(page.getByRole("menuitemradio", { name: "home" })).click();
  await expect(main.getByRole("article")).toHaveText(/Plan/);
  await expect(main.getByRole("region", { name: "Tasks" })).toHaveCount(0);
  await chooseView(page, "Tasks");
  await expect(main.getByRole("status")).toBeVisible();

  await page.goto(`/projects/${projectOf(page)}`);
  await waitUntilLive(page);
  await chooseView(page, "All");
  await expect(taskCheckbox(page, "Oldest")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("textbox", { name: "Search" }).fill("Oldest");
  await page.getByRole("option", { name: /Oldest/ }).first().click();
  await expect(main.getByRole("listitem").filter({ hasText: "Oldest" })).toBeInViewport();
  // Only for now: the project still opens in the mural.
  await reload(page);
  await expect(pageTitle(page)).toHaveText("My tasks");
  await expect(views(page).first()).toHaveAttribute("aria-pressed", "true");
});

test("on a touch screen the mural has two columns, with its menus in sight", async ({ signedInPage: page, browser }) => {
  await fill(page, { tasks: [{ title: "Milk" }], notes: [{ title: "Plan" }, { title: "Other" }] });
  const phone = await browser.newContext({ storageState: await page.context().storageState(), hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const screen = await phone.newPage();
  await screen.goto(page.url());
  const cards = screen.getByRole("main").getByRole("article");
  await expect(cards).toHaveCount(2);
  const [first, second] = [await cards.nth(0).boundingBox(), await cards.nth(1).boundingBox()];
  expect(first?.y).toBe(second?.y);
  expect(first?.x).toBeLessThan(second?.x ?? 0);
  await expect(cards.nth(0).getByRole("button", { name: "Note options" })).toHaveCSS("opacity", "1");
  await phone.close();
});

test("filtering by a person shows the list, and going back to the mural clears it", async ({ signedInPage: page, browser, baseURL }) => {
  const pal = { username: `samwise_ui_pal_${Date.now().toString(36)}`, password: "Ui-pal-password-1" };
  const other = await browser.newContext({ baseURL: baseURL ?? "" });
  expect((await other.request.post("/api/signup", { data: pal, headers: ownAddress(pal.username) })).status()).toBe(200);
  try {
    await fill(page, { notes: [{ title: "Plan" }] });
    const joined = await (await page.request.post(`/api/projects/${projectOf(page)}/members`, { data: { username: pal.username } })).json();
    const id = joined.members.find((member: { username: string }) => member.username === pal.username).id;
    await fill(page, { tasks: [{ title: "Theirs", assignedTo: id }, { title: "Anyone's" }] });
    const main = page.getByRole("main");
    await expect(main.getByRole("article")).toHaveCount(1);
    await main.getByRole("group", { name: "Filter by member" }).getByRole("button", { name: new RegExp(pal.username) }).click();
    await expect(taskCheckbox(page, "Theirs")).toBeVisible();
    await expect(taskCheckbox(page, "Anyone's")).toHaveCount(0);
    const person = main.getByRole("group", { name: "Filter by member" }).getByRole("button", { name: new RegExp(pal.username) });
    await person.click(); // clearing the filter goes back too
    await expect(main.getByRole("article")).toHaveCount(1);
    await person.click();
    await expect(main.getByRole("article")).toHaveCount(0);
    await chooseView(page, "All");
    await expect(main.getByRole("article")).toHaveCount(1);
    await expect(taskCheckbox(page, "Anyone's")).toBeVisible();
  } finally {
    await other.request.delete("/api/me", { data: { password: pal.password } });
    await other.close();
  }
});

test("a link shows its page's picture, and its site's initial when there is none or it doesn't load", async ({ signedInPage: page }) => {
  // The test server doesn't visit real sites: the previews are added to its answer.
  await page.route("**/api/links", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response }); // the account is deleted at the end
    const links: { id: number; title: string }[] = await response.json();
    const size = { width: 1200, height: 600 };
    await route.fulfill({ response, json: links.map((link) => (link.title === "Plain" ? link : { ...link, preview: { id: link.title === "Lamp" ? 1 : 2, ...size } })) });
  });
  const picture = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600"><rect width="1200" height="600" fill="teal"/></svg>';
  await page.route("**/api/links/*/preview?v=1", (route) => route.fulfill({ contentType: "image/svg+xml", body: picture }));
  await page.route("**/api/links/*/preview?v=2", (route) => route.fulfill({ status: 404 }));
  await fill(page, {
    notes: [{ title: "Plan" }],
    links: [{ url: "https://example.com/lamp", title: "Lamp" }, { url: "https://example.org/", title: "Broken" }, { url: "https://example.net/", title: "Plain" }],
  });
  await reload(page);
  const cardOf = (title: string) => page.getByRole("main").getByRole("article").filter({ hasText: title });
  await expect.poll(() => page.evaluate("document.querySelector('main article img')?.naturalWidth ?? 0")).toBeGreaterThan(0);
  const box = await cardOf("Lamp").locator("img").boundingBox();
  expect(box && box.width / box.height).toBeCloseTo(2, 1);
  for (const title of ["Broken", "Plain"]) {
    await expect(cardOf(title).locator("img")).toHaveCount(0);
    await expect(cardOf(title).getByText("e", { exact: true })).toBeVisible();
  }
  // Back online, it's asked for again.
  await page.route("**/api/links/*/preview?v=2", (route) => route.fulfill({ contentType: "image/svg+xml", body: picture }));
  await page.evaluate("window.dispatchEvent(new Event('online'))");
  await expect(cardOf("Broken").locator("img")).toBeVisible();
});
