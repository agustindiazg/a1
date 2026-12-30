// Saved links: a click opens the page itself; everything about the link is in its row's menu.
import { expect, sidebar, test } from "./support.ts";

test("a link opens from its project and from Links, and its menu shows the details", async ({ signedInPage: page }) => {
  const url = "https://example.com/poster";
  await page.context().route(url, (route) => route.fulfill({ contentType: "text/html", body: "<title>Poster</title>" }));
  const projectId = Number(page.url().split("/").pop());
  await page.request.post("/api/links", { data: { url, title: "Poster", projectId } });
  await page.reload();
  const main = page.getByRole("main");

  for (const place of ["project", "Links"]) {
    if (place === "Links") await sidebar(page).getByRole("button", { name: "Links" }).click();
    const opened = page.context().waitForEvent("page");
    await main.getByRole("link", { name: /Poster/ }).click();
    const tab = await opened;
    await expect(tab).toHaveURL(url);
    await tab.close();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }

  await main.getByRole("button", { name: "Link options" }).click();
  await page.getByRole("menuitem", { name: "Link details" }).click();
  await expect(page.getByRole("dialog", { name: "Link details" }).getByText(url)).toBeVisible();
});
