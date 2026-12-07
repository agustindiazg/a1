import { expect, newTaskBox, pageTitle, reload, sidebar, test } from "./support.ts";

test("sign up, sign out, reject a wrong password, sign in, and stay signed in after a reload", async ({ page, account }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Create account" }).click(); // switches the form to sign-up
  await page.getByLabel("Username").fill(account.username);
  await page.getByLabel("Password", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page).toHaveURL(/\/projects\/\d+$/);
  await expect(pageTitle(page)).toHaveText("My tasks");
  await expect(page.getByText(account.username)).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(sidebar(page)).toHaveCount(0);

  await page.getByLabel("Username").fill(account.username);
  await page.getByLabel("Password", { exact: true }).fill("not-the-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Wrong username or password" })).toBeVisible();

  await page.getByLabel("Password", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/projects\/\d+$/);
  await expect(newTaskBox(page)).toBeVisible();

  await reload(page);
  await expect(newTaskBox(page)).toBeVisible();
  await expect(page.getByText(account.username)).toBeVisible();
});

test("sign-up rejects a password shorter than 8 characters", async ({ page, account }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.getByLabel("Username").fill(account.username);
  await page.getByLabel("Password", { exact: true }).fill("short");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(newTaskBox(page)).toHaveCount(0);
});
