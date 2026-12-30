// A note's row, in its project and in Notes: its menu moves and deletes it without opening it.
import { expect, sidebar, test } from "./support.ts";

test("a note is deleted from its project and from a search, undone, and moved", async ({ signedInPage: page }) => {
  const projectId = Number(page.url().split("/").pop());
  for (const title of ["Itinerary", "Packing"]) await page.request.post("/api/notes", { data: { title, body: "", projectId } });
  const main = page.getByRole("main");
  const note = (title: string) => main.getByRole("button", { name: new RegExp(`^${title}`) });
  const choose = async (index: number, item: string) => {
    await main.getByRole("button", { name: "Note options" }).nth(index).click();
    await page.getByRole("menuitem", { name: item }).click();
  };
  await expect(note("Packing")).toBeVisible();

  // Newest first: Packing, then Itinerary.
  await choose(0, "Delete note");
  await expect(note("Packing")).toHaveCount(0);
  await expect(note("Itinerary")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/projects/${projectId}$`));
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(note("Packing")).toBeVisible();

  await choose(0, "Move to");
  await page.getByRole("menuitemradio", { name: "Private" }).click();
  await expect(note("Packing")).toHaveCount(0);

  await sidebar(page).getByRole("button", { name: "Notes" }).click();
  await page.getByRole("searchbox", { name: "Search notes" }).fill("Itinerary");
  await expect(note("Packing")).toHaveCount(0);
  await choose(0, "Delete note");
  await expect(note("Itinerary")).toHaveCount(0);
  await page.reload();
  await expect(note("Packing")).toBeVisible();
  await expect(note("Itinerary")).toHaveCount(0);
});
