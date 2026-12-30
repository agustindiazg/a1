import { addTask, expect, pageTitle, reload, sidebar, taskCheckbox, test, waitUntilLive } from "./support.ts";

test("create a project, switch between projects, and keep the project through back, forward and reload", async ({ signedInPage: page }) => {
  const firstUrl = page.url();
  await addTask(page, "In the first project");

  await page.getByRole("button", { name: "New project" }).click();
  await page.getByRole("dialog", { name: "New project" }).getByRole("textbox", { name: "Name" }).fill("Groceries");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(pageTitle(page)).toHaveText("Groceries");
  const groceriesUrl = page.url();
  expect(groceriesUrl).toMatch(/\/projects\/\d+$/);
  expect(groceriesUrl).not.toBe(firstUrl);
  await expect(taskCheckbox(page, "In the first project")).toHaveCount(0);
  await addTask(page, "Eggs");

  await sidebar(page).getByRole("button", { name: /^My tasks/ }).click();
  await expect(page).toHaveURL(firstUrl);
  await expect(pageTitle(page)).toHaveText("My tasks");
  await expect(taskCheckbox(page, "In the first project")).toBeVisible();
  await expect(taskCheckbox(page, "Eggs")).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveURL(groceriesUrl);
  await expect(pageTitle(page)).toHaveText("Groceries");
  await page.goForward();
  await expect(page).toHaveURL(firstUrl);
  await expect(pageTitle(page)).toHaveText("My tasks");

  await page.goto(groceriesUrl);
  await expect(pageTitle(page)).toHaveText("Groceries");
  await expect(taskCheckbox(page, "Eggs")).toBeVisible();
  await reload(page);
  await expect(pageTitle(page)).toHaveText("Groceries");
});

test("smart views map to their own URLs, and back, forward and reload keep the view", async ({ signedInPage: page }) => {
  const projectUrl = page.url();
  await addTask(page, "Pay rent");
  const views = [
    ["Images", "/images", "Images"],
    ["Today", "/today", "Today"],
    ["Upcoming", "/upcoming", "Upcoming"],
    ["All", "/all", "All"],
    ["Notes", "/notes", "Notes"],
    ["Links", "/links", "Links"],
  ] as const;
  for (const [button, path, title] of views) {
    await sidebar(page).getByRole("button", { name: new RegExp(`^${button}\\b`) }).first().click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(pageTitle(page)).toHaveText(title);
  }

  await page.goBack(); // Notes
  await expect(page).toHaveURL(/\/notes$/);
  await expect(pageTitle(page)).toHaveText("Notes");
  await page.goBack(); // All
  await expect(page).toHaveURL(/\/all$/);
  await expect(taskCheckbox(page, "Pay rent")).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(/\/notes$/);

  await reload(page);
  await expect(page).toHaveURL(/\/notes$/);
  await expect(pageTitle(page)).toHaveText("Notes");

  // A deep link opens the view it names, and a project URL opens that project.
  await page.goto("/all");
  await expect(pageTitle(page)).toHaveText("All");
  await expect(taskCheckbox(page, "Pay rent")).toBeVisible();
  await page.goto(projectUrl);
  await expect(pageTitle(page)).toHaveText("My tasks");
});

test("a task due today shows up in Today; an unknown project URL falls back to a real project", async ({ signedInPage: page }) => {
  const projectUrl = page.url();
  await addTask(page, "Send invoice today", "Send invoice");
  await addTask(page, "Someday task");

  await page.goto("/today");
  await expect(pageTitle(page)).toHaveText("Today");
  await expect(taskCheckbox(page, "Send invoice")).toBeVisible();
  await expect(taskCheckbox(page, "Someday task")).toHaveCount(0);

  await page.goto("/projects/999999999");
  await waitUntilLive(page);
  await expect(page).toHaveURL(projectUrl);
  await expect(pageTitle(page)).toHaveText("My tasks");
});

test("a project is renamed by editing its title in place", async ({ signedInPage: page }) => {
  const field = pageTitle(page).getByRole("textbox", { name: "Name" });
  const edit = () => pageTitle(page).getByRole("button").click();

  await edit();
  await expect(field).toBeFocused();
  await field.fill("Poster");
  await field.press("Enter");
  await expect(pageTitle(page)).toHaveText("Poster");
  await expect(pageTitle(page)).toBeFocused();
  await expect(sidebar(page).getByRole("button", { name: "Poster", exact: true })).toBeVisible();

  // Escape and an empty name change nothing; clicking elsewhere saves.
  await edit();
  await field.fill("Oops");
  await field.press("Escape");
  await expect(pageTitle(page)).toHaveText("Poster");
  await edit();
  await field.fill("  ");
  await field.press("Enter");
  await expect(pageTitle(page)).toHaveText("Poster");
  await edit();
  await field.fill("Brand");
  await page.getByRole("region", { name: "What do you want to add?" }).getByRole("heading").click();
  await expect(pageTitle(page)).toHaveText("Brand");
  await reload(page);
  await expect(pageTitle(page)).toHaveText("Brand");

  // The sidebar's menu, with no title beside it, still offers it.
  await page.getByRole("button", { name: "Options for Brand" }).click();
  await expect(page.getByRole("menuitem", { name: "Rename…" })).toBeVisible();
});

test("a project's settings hold what its menu did, and delete it after asking", async ({ signedInPage: page }) => {
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByRole("dialog", { name: "New project" }).getByRole("textbox", { name: "Name" }).fill("Trip");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(pageTitle(page)).toHaveText("Trip");
  const settings = page.getByRole("dialog", { name: "Project settings" });
  const open = () => page.getByRole("main").getByRole("button", { name: "Project settings" }).click();

  await open();
  await expect(settings.getByRole("button", { name: "Delete project…" })).toBeVisible();
  await expect(settings.getByText("Completed tasks")).toHaveCount(0); // nothing about tasks in a project without them
  await expect(settings.getByRole("button", { name: "Copy as Markdown" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await addTask(page, "Pack");

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await open();
  await expect(settings.getByText("Completed tasks")).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 700 });
  expect(await settings.evaluate((el) => el.scrollHeight - el.clientHeight), "fits a laptop without scrolling").toBeLessThanOrEqual(0);
  await settings.getByRole("button", { name: "Copy as Markdown" }).click();
  await expect.poll(() => page.evaluate("navigator.clipboard.readText()")).toBe("# Trip\n\n- [ ] Pack");

  await settings.getByRole("button", { name: "Delete project…" }).click();
  const ask = page.getByRole("alertdialog", { name: 'Delete "Trip"?' });
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: "Delete project…" }).click();
  await ask.getByRole("button", { name: "Delete project" }).click();
  await expect(settings).toHaveCount(0);
  await expect(pageTitle(page)).toHaveText("My tasks");
  await expect(sidebar(page).getByRole("button", { name: "Trip", exact: true })).toHaveCount(0);
});

test("on a phone with many projects, the home's header creates another without scrolling", async ({ signedInPage: page }) => {
  for (let i = 1; i <= 12; i++) await page.request.post("/api/projects", { data: { name: `Project ${i}` } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/projects");
  await expect(page.getByRole("main").getByRole("button", { name: "Project 12", exact: true })).toBeAttached();
  const create = page.getByRole("main").getByRole("button", { name: "New project" });
  await expect(create).toHaveCount(1);
  await expect(create).toBeInViewport();
  await create.click();
  await expect(page.getByRole("dialog", { name: "New project" })).toBeVisible();
});
