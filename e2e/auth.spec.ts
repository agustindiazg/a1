import { expect, newTaskBox, pageTitle, reload, sidebar, test } from "./support.ts";

test("sign up, sign out, reject a wrong password, sign in, and stay signed in after a reload", async ({ page, account }) => {
  await page.goto("/login");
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
  await page.goto("/signup");
  await page.getByLabel("Username").fill(account.username);
  await page.getByLabel("Password", { exact: true }).fill("short");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/\/signup$/);
  await expect(newTaskBox(page)).toHaveCount(0);
});

test("the landing page opens sign-in, Back returns to it, and it switches to Spanish", async ({ page }) => {
  const title = page.getByRole("heading", { level: 1 });
  await page.goto("/");
  await expect(title).toHaveText("The shared to-do list your team and your AI agents use, live.");
  await expect(page.getByRole("button", { name: "Try it free, no sign up" }).first()).toBeVisible();

  await page.getByRole("navigation", { name: "Site" }).getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByLabel("Username")).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(title).toHaveText("The shared to-do list your team and your AI agents use, live.");

  await page.getByRole("button", { name: "Cambiar a español" }).click();
  await expect(title).toHaveText("La lista compartida que usan tu equipo y tus agentes de IA, en vivo.");
});
