// Saved links: a click on the row shows its details; the icon beside it opens the page.
import { expect, sidebar, test } from "./support.ts";

test("a link's row shows its details and its icon opens the page, in its project and in Links", async ({ signedInPage: page }) => {
  const url = "https://example.com/poster";
  await page.context().route(url, (route) => route.fulfill({ contentType: "text/html", body: "<title>Poster</title>" }));
  const projectId = Number(page.url().split("/").pop());
  await page.request.post("/api/links", { data: { url, title: "Poster", projectId } });
  await page.reload();
  const main = page.getByRole("main");

  for (const place of ["project", "Links"]) {
    if (place === "Links") await sidebar(page).getByRole("button", { name: "Links" }).click();
    const opened = page.context().waitForEvent("page");
    await main.getByRole("link", { name: "Open link: Poster" }).click();
    const tab = await opened;
    await expect(tab).toHaveURL(url);
    await tab.close();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await main.getByRole("button", { name: /^Poster/ }).click();
    const details = page.getByRole("dialog", { name: "Link details" });
    await expect(details.getByText(url)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(details).toHaveCount(0);
  }
});
