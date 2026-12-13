import { addSubtask, addTask, expect, pageTitle, taskCheckbox, taskList, test, waitUntilLive } from "./support.ts";

test("project, task and subtask changes reach another open page without reloading", async ({ signedInPage: page }) => {
  const other = await page.context().newPage();
  try {
    await other.goto(page.url());
    await waitUntilLive(other);
    const projectPath = new URL(page.url()).pathname;
    const renamed = await page.request.patch(`/api${projectPath}`, { data: { name: "Travel" } });
    expect(renamed.status()).toBe(200);
    await expect(pageTitle(other)).toHaveText("Travel");

    await addTask(page, "Pack");
    await expect(taskCheckbox(other, "Pack")).toBeVisible();
    await taskList(page).getByRole("button", { name: "Pack", exact: true }).click();
    await addSubtask(page.getByRole("complementary", { name: "Details" }), page, "Passport");
    await taskList(other).getByRole("button", { name: "0/1", exact: true }).click();
    await taskList(other).getByRole("checkbox", { name: "Passport" }).check();
    await expect(taskCheckbox(page, "Pack")).toBeChecked();
    await expect(taskList(page).getByRole("button", { name: "1/1", exact: true })).toBeVisible();
  } finally {
    await other.close();
  }
});
