import { expect, pageTitle, test } from "./support.ts";

test("a guest starts without projects and creates the first one, also from the phone's + button", async ({ page }) => {
  await page.goto("/");
  expect((await page.request.post("/api/guest")).status()).toBe(200);
  await page.reload();
  try {
    await expect(pageTitle(page)).toHaveText("Projects");
    await expect(page.getByText("My tasks")).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 844 });
    // The page has its own "New project" row; the last button is the round one beside the dock.
    await page.getByRole("button", { name: "New project" }).last().click();
    const dialog = page.getByRole("dialog", { name: "New project" });
    await dialog.getByRole("textbox").first().fill("Trip");
    await dialog.getByRole("textbox").first().press("Enter");
    await expect(pageTitle(page)).toHaveText("Trip");
    await expect(page.getByRole("main").getByRole("button", { name: "Image" })).toBeVisible();
  } finally {
    expect((await page.request.delete("/api/me")).status()).toBe(204);
  }
});
