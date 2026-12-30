import { addTask, expect, newTaskBox, pageTitle, reload, sidebar, taskCheckbox, test, waitUntilLive } from "./support.ts";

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
  await expect(newTaskBox(page)).toBeVisible();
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
