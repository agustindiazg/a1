import { addSubtask, addTask, expect, newTaskBox, reload, taskCheckbox, taskList, test } from "./support.ts";

test("create, edit, complete and uncheck a task", async ({ signedInPage: page }) => {
  await addTask(page, "Buy milk");
  await expect(taskList(page).getByRole("button", { name: "Buy milk", exact: true })).toBeVisible();

  await page.getByRole("button", { name: 'Options for "Buy milk"' }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await page.getByRole("textbox", { name: "Task title" }).fill("Buy oat milk");
  await page.getByRole("textbox", { name: "Task title" }).press("Enter");
  await expect(taskCheckbox(page, "Buy oat milk")).toBeVisible();
  await expect(taskCheckbox(page, "Buy milk")).toHaveCount(0);

  await taskCheckbox(page, "Buy oat milk").check();
  await expect(taskCheckbox(page, "Buy oat milk")).toBeChecked();
  await expect(page.getByRole("button", { name: /^Completed · 1$/ })).toBeVisible();

  // The change is on the server, not just in the page.
  await reload(page);
  await expect(taskCheckbox(page, "Buy oat milk")).toBeChecked();

  await taskCheckbox(page, "Buy oat milk").uncheck();
  await expect(taskCheckbox(page, "Buy oat milk")).not.toBeChecked();
  await expect(page.getByRole("button", { name: /^Completed/ })).toHaveCount(0);
  await reload(page);
  await expect(taskCheckbox(page, "Buy oat milk")).not.toBeChecked();
});

test("subtasks are added in the details pane; completing the last one completes the task, and unchecking one reopens it", async ({ signedInPage: page }) => {
  await addTask(page, "Plan trip");
  await taskList(page).getByRole("button", { name: "Plan trip", exact: true }).click();

  const details = page.getByRole("complementary", { name: "Details" });
  await expect(details.getByRole("textbox", { name: "Task title" })).toHaveValue("Plan trip");
  await addSubtask(details, page, "Book flights");
  await addSubtask(details, page, "Book hotel");
  await details.getByRole("button", { name: "Close details" }).click();

  // The row shows a done/total chip that opens its subtasks.
  await taskList(page).getByRole("button", { name: "0/2", exact: true }).click();
  const subtasks = taskList(page).getByRole("list", { name: "Subtasks" });
  await subtasks.getByRole("checkbox", { name: "Book flights" }).check();
  await expect(taskList(page).getByRole("button", { name: "1/2", exact: true })).toBeVisible();
  await expect(taskCheckbox(page, "Plan trip")).not.toBeChecked();

  await subtasks.getByRole("checkbox", { name: "Book hotel" }).check();
  await expect(taskCheckbox(page, "Plan trip")).toBeChecked();
  await reload(page);
  await expect(taskCheckbox(page, "Plan trip")).toBeChecked();
  await expect(taskList(page).getByRole("button", { name: "2/2", exact: true })).toBeVisible();

  await taskList(page).getByRole("button", { name: "2/2", exact: true }).click();
  await subtasks.getByRole("checkbox", { name: "Book hotel" }).uncheck();
  await expect(taskCheckbox(page, "Plan trip")).not.toBeChecked();
});

test("a deleted task can be restored with Undo, and a deletion survives a reload", async ({ signedInPage: page }) => {
  await addTask(page, "Water plants");
  await addTask(page, "Call mom");

  await page.getByRole("button", { name: 'Options for "Water plants"' }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(taskCheckbox(page, "Water plants")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(taskCheckbox(page, "Water plants")).toBeVisible();

  await reload(page);
  await expect(taskCheckbox(page, "Water plants")).toBeVisible();

  await page.getByRole("button", { name: 'Options for "Call mom"' }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(taskCheckbox(page, "Call mom")).toHaveCount(0);
  await reload(page);
  await expect(taskCheckbox(page, "Water plants")).toBeVisible();
  await expect(taskCheckbox(page, "Call mom")).toHaveCount(0);
});

test("clear completed removes only done tasks; uncheck all reopens them", async ({ signedInPage: page }) => {
  for (const title of ["One", "Two", "Three"]) await addTask(page, title);
  await taskCheckbox(page, "One").check();
  await taskCheckbox(page, "Two").check();
  await expect(page.getByRole("button", { name: /^Completed · 2$/ })).toBeVisible();

  await page.getByRole("button", { name: "Project options" }).click();
  await page.getByRole("menuitem", { name: "Uncheck all (2)" }).click();
  await expect(taskCheckbox(page, "One")).not.toBeChecked();
  await expect(taskCheckbox(page, "Two")).not.toBeChecked();

  await taskCheckbox(page, "Two").check();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Clear 1 completed task?" }).getByRole("button", { name: "Clear completed" }).click();
  await expect(taskCheckbox(page, "Two")).toHaveCount(0);
  await expect(taskCheckbox(page, "One")).toBeVisible();
  await expect(taskCheckbox(page, "Three")).toBeVisible();

  await reload(page);
  await expect(taskCheckbox(page, "Two")).toHaveCount(0);
  await expect(taskList(page).getByRole("checkbox")).toHaveCount(2);
  await expect(newTaskBox(page)).toBeVisible();
});
