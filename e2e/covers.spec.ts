// Covers: chosen in a project's settings or a view's form, shown across the top of the page and changed there.
import { expect, sidebar, test } from "./support.ts";

test("a project gets a cover in its settings, and changes and removes it from the page", async ({ signedInPage: page }) => {
  const main = page.getByRole("main");
  const cover = main.getByRole("button", { name: /^Cover:/ });
  await expect(cover).toHaveCount(0);

  await main.getByRole("button", { name: "Project settings" }).click();
  const settings = page.getByRole("dialog", { name: "Project settings" });
  await settings.getByRole("radio", { name: "Ocean" }).click();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(cover).toHaveAccessibleName("Cover: Ocean. Change cover");

  const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && /\/api\/projects\/\d+$/.test(r.url()));
  await cover.click();
  await page.getByRole("radio", { name: "Dusk" }).click();
  expect((await saved).status()).toBe(200);
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(cover).toHaveAccessibleName("Cover: Dusk. Change cover");

  await cover.click();
  await page.getByRole("radio", { name: "No cover" }).click();
  await expect(cover).toHaveCount(0);
  await expect(page.getByRole("radio")).toHaveCount(0);
});

test("a custom view has a cover too", async ({ signedInPage: page }) => {
  await sidebar(page).getByRole("button", { name: "New view" }).click();
  const form = page.getByRole("dialog", { name: "New view" });
  await form.getByRole("textbox", { name: "Name" }).fill("Home");
  await form.getByRole("radio", { name: "Mint" }).click();
  await form.getByRole("checkbox", { name: "My tasks" }).click();
  await form.getByRole("button", { name: "Create view" }).click();
  const cover = page.getByRole("main").getByRole("button", { name: /^Cover:/ });
  await expect(cover).toHaveAccessibleName("Cover: Mint. Change cover");
  await cover.click();
  await page.getByRole("radio", { name: "Sand" }).click();
  await expect(cover).toHaveAccessibleName("Cover: Sand. Change cover");
});

test("on a phone, the top bar's fade stays off the cover until content scrolls beneath it", async ({ signedInPage: page }) => {
  const id = Number(page.url().split("/").pop());
  await page.request.patch(`/api/projects/${id}`, { data: { cover: "peach" } });
  for (let i = 1; i <= 20; i++) await page.request.post(`/api/projects/${id}/tasks`, { data: { title: `Task ${i}` } });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/projects/${id}`);
  const cover = page.getByRole("button", { name: /^Cover:/ });
  await expect(cover).toBeVisible();
  const bar = page.locator(".ios-mobile-topbar");
  await expect(bar).toHaveCSS("opacity", "0", { pseudo: "before" });
  const scroller = page.locator(".app-main");
  await scroller.evaluate((el) => el.scrollTo(0, 400));
  await expect(bar).toHaveCSS("opacity", "1", { pseudo: "before" });
  await scroller.evaluate((el) => el.scrollTo(0, 0));
  await expect(bar).toHaveCSS("opacity", "0", { pseudo: "before" });
});
