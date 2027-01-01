// Adding to a project: tasks are one of the things it can hold, so a project without them doesn't mention them.
import { addFromMenu, addTask, chooseView, expect, newTaskBox, pageTitle, reload, taskCheckbox, test } from "./support.ts";

test("a project shows tasks only once it has one, or one is being added", async ({ signedInPage: page }) => {
  const main = page.getByRole("main");
  const prompt = main.getByRole("region", { name: "What do you want to add?" });
  const tasks = main.getByRole("region", { name: "Tasks" });
  await expect(prompt.getByRole("button")).toHaveCount(4);
  await expect(tasks).toHaveCount(0);
  await expect(main.getByRole("button", { name: "Sort" })).toHaveCount(0);

  await prompt.getByRole("button", { name: "Link" }).click();
  const form = page.getByRole("dialog", { name: "New link" });
  await form.getByLabel("URL").fill("https://example.com/poster");
  await form.getByRole("button", { name: "Save link" }).click();
  await expect(main.getByRole("link", { name: "Open link: example.com" })).toBeVisible();
  await expect(prompt).toHaveCount(0);
  await expect(tasks).toHaveCount(0);

  // A task is added like the rest: in a form, which changing your mind closes.
  await addFromMenu(page, "Task");
  await expect(newTaskBox(page)).toBeFocused();
  await newTaskBox(page).press("Escape");
  await expect(newTaskBox(page)).toHaveCount(0);
  await expect(tasks).toHaveCount(0);

  await addTask(page, "Print it");
  await reload(page);
  await chooseView(page, "Tasks");
  await expect(main.getByRole("button", { name: "Sort" })).toBeVisible();

  // The last task takes its view with it.
  await main.getByRole("listitem").filter({ hasText: "Print it" }).press("Backspace");
  await expect(tasks).toHaveCount(0);
  await expect(pageTitle(page)).toBeFocused();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(taskCheckbox(page, "Print it")).toBeVisible();
});

test("the Add menu creates notes, links and images in the project", async ({ signedInPage: page }) => {
  const projectId = String(Number(page.url().split("/").pop()));
  for (const [kind, title] of [["Link", "New link"], ["Image", "New image"]] as const) {
    await addFromMenu(page, kind);
    const form = page.getByRole("dialog", { name: title });
    await expect(form.getByRole("combobox")).toHaveValue(projectId);
    await form.press("Escape");
    await expect(form).toHaveCount(0);
  }
  await addFromMenu(page, "Note");
  await expect(page).toHaveURL(/\/notes\/\d+$/);
});

test("on a phone, an empty project offers the same choices", async ({ signedInPage: page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("region", { name: "What do you want to add?" }).getByRole("button", { name: "Task" }).click();
  await expect(page.getByRole("dialog", { name: "New task" })).toBeVisible();
  await newTaskBox(page).press("Escape");
  await expect(newTaskBox(page)).toHaveCount(0);

  // So does the round + beside the dock, whatever the project has.
  const add = page.getByRole("button", { name: "Add", exact: true });
  await add.click();
  await expect(page.getByRole("menuitem")).toHaveText([/^Task/, "Note", "Link", "Image"]);
  await page.getByRole("menuitem", { name: "Task" }).click();
  await expect(newTaskBox(page)).toBeVisible();
  await newTaskBox(page).press("Escape");
  await add.click();
  await page.getByRole("menuitem", { name: "Link" }).click();
  await expect(page.getByRole("dialog", { name: "New link" })).toBeVisible();
});

test("the new-task form reads the title into its fields and adds several in a row", async ({ signedInPage: page }) => {
  await page.keyboard.press("n");
  const form = page.getByRole("dialog", { name: "New task" });
  await newTaskBox(page).fill("Call the printer tomorrow");
  await expect(form.getByLabel("Due date")).toHaveValue(/^\d{4}-\d\d-\d\d$/);
  await form.getByRole("combobox", { name: "Priority" }).selectOption("High");
  const [first] = await Promise.all([
    page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/tasks")),
    form.getByRole("button", { name: "Save and add another" }).click(),
  ]);
  expect(first.postDataJSON()).toMatchObject({ title: "Call the printer", priority: 3, dueDate: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
  await expect(newTaskBox(page)).toBeFocused();
  await expect(newTaskBox(page)).toHaveValue("");
  await expect(form.getByRole("combobox", { name: "Priority" })).toHaveValue("0");
  await newTaskBox(page).fill("Pay");
  await newTaskBox(page).press("Enter");
  await expect(form).toHaveCount(0);
  await expect(taskCheckbox(page, "Call the printer (Priority: High)")).toBeVisible();
  await expect(taskCheckbox(page, "Pay")).toBeVisible();

  // The list starts with another way to add one.
  await page.getByRole("region", { name: "Tasks" }).getByRole("button", { name: "New task" }).click();
  await expect(newTaskBox(page)).toBeFocused();
});

test("a task the server rejects comes back to the form with its text", async ({ signedInPage: page }) => {
  await page.route(/\/api\/projects\/\d+\/tasks$/, (route) => route.fulfill({ status: 400, json: { error: "No" } }));
  await addFromMenu(page, "Task");
  await newTaskBox(page).fill("Keep me");
  await newTaskBox(page).press("Enter");
  await expect(newTaskBox(page)).toHaveValue("Keep me");
  await expect(taskCheckbox(page, "Keep me")).toHaveCount(0);
});

test("on a short phone screen, as with the keyboard open, the new-task sheet scrolls instead of cutting its cards", async ({ signedInPage: page }) => {
  await page.setViewportSize({ width: 360, height: 480 });
  await page.getByRole("region", { name: "What do you want to add?" }).getByRole("button", { name: "Task" }).click();
  const sheet = page.getByRole("dialog", { name: "New task" });
  await expect(newTaskBox(page)).toHaveAttribute("autocomplete", "off");

  // Every card keeps its full height: nothing is hidden behind a card's rounded edge.
  const clipped = await sheet.locator(".ios-grouped-card").evaluateAll((cards) =>
    cards.filter((card) => card.scrollHeight > card.clientHeight + 1).length,
  );
  expect(clipped).toBe(0);
  const tagsRow = sheet.getByRole("button", { name: "Tags" });
  await tagsRow.scrollIntoViewIfNeeded();
  await expect(tagsRow).toBeInViewport();

  // On a common Android width the date chips share one row with their icon, even with a date chosen.
  // (Narrower, how many fit depends on the fonts, and the row wraps.)
  await page.setViewportSize({ width: 412, height: 480 });
  const dates = sheet.getByRole("group", { name: "Due date" });
  await dates.getByRole("button", { name: "Tomorrow" }).click();
  expect((await dates.boundingBox())?.height ?? 0).toBeLessThan(60);
  // A picked date is cleared beside its picker.
  await dates.getByRole("button", { name: "Pick date" }).click();
  await sheet.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(sheet.locator('input[type="date"]')).toHaveCount(0);
  await expect(dates.getByRole("button", { name: "Tomorrow" })).not.toHaveAttribute("data-active", "true");
});
