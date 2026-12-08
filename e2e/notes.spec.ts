import { expect, pageTitle, reload, sidebar, taskCheckbox, taskList, test } from "./support.ts";

test("checkbox lines in a note become tasks in its project, and checking one in the list updates it", async ({ signedInPage: page }) => {
  await page.getByRole("button", { name: "Project options" }).click();
  await page.getByRole("menuitem", { name: "New note" }).click();
  await expect(page).toHaveURL(/\/notes\/\d+$/);

  await page.getByRole("textbox", { name: "Untitled" }).fill("Trip plan");
  const body = page.getByRole("textbox", { name: /Write something/ });
  await body.click();
  // Enter after a checkbox line continues the list, so the second line only needs its text.
  await body.pressSequentially("Packing\n- [ ] Passport\nSunscreen");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  await page.getByRole("main").getByRole("button", { name: "My tasks", exact: true }).click();
  await expect(pageTitle(page)).toHaveText("My tasks");
  await expect(taskCheckbox(page, "Passport")).toBeVisible();
  await expect(taskCheckbox(page, "Sunscreen")).toBeVisible();
  await expect(taskList(page).getByText("Trip plan").first()).toBeVisible();

  await taskCheckbox(page, "Passport").check();
  await reload(page);
  await expect(taskCheckbox(page, "Passport")).toBeChecked();
  await expect(taskCheckbox(page, "Sunscreen")).not.toBeChecked();

  // The note is listed under Notes and opens again from there.
  await sidebar(page).getByRole("button", { name: /^Notes/ }).click();
  await page.getByRole("button", { name: /Trip plan/ }).first().click();
  await expect(page).toHaveURL(/\/notes\/\d+$/);
  await expect(page.getByRole("textbox", { name: "Trip plan" }).or(page.getByRole("textbox", { name: "Untitled" }))).toBeVisible();
});
