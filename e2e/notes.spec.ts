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

test("a note keeps reference links in its links panel, beside the addresses written in its text", async ({ signedInPage: page }) => {
  await page.getByRole("button", { name: "Project options" }).click();
  await page.getByRole("menuitem", { name: "New note" }).click();
  await page.getByRole("textbox", { name: "Untitled" }).fill("Trip plan");
  const body = page.getByRole("textbox", { name: /Write something/ });
  await body.click();
  await body.pressSequentially("Read [the map](https://maps.example.com/tokyo) first.");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  await page.getByRole("main").getByRole("button", { name: "Links", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "Links" });
  await expect(panel.getByRole("region", { name: "In the text" }).getByRole("link", { name: /the map/ })).toHaveAttribute("href", "https://maps.example.com/tokyo");

  // A pasted address without a scheme is saved with the note, and the text stays as it was.
  const add = panel.getByRole("textbox", { name: "Paste a link…" });
  await add.fill("hotel.example.com/booking");
  await add.press("Enter");
  const saved = panel.getByRole("region", { name: "Saved" });
  await expect(saved.getByRole("link", { name: /hotel\.example\.com/ })).toHaveAttribute("href", "https://hotel.example.com/booking");
  await expect(add).toHaveValue("");
  await expect(body).not.toContainText("hotel.example.com");

  // Removing it can be undone.
  await saved.getByRole("button", { name: /^Remove link/ }).click();
  await expect(saved).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(saved.getByRole("link", { name: /hotel\.example\.com/ })).toBeVisible();

  // The panel stays open across a reload, with the link still there.
  await reload(page);
  await expect(page.getByRole("complementary", { name: "Links" }).getByRole("region", { name: "Saved" }).getByRole("link", { name: /hotel\.example\.com/ })).toBeVisible();
  await page.getByRole("main").getByRole("button", { name: "Links", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Links" })).toHaveCount(0);
});

test("a comment is written under its line from the 💬 in the margin, and stays out of the note's text", async ({ signedInPage: page }) => {
  await page.getByRole("button", { name: "Project options" }).click();
  await page.getByRole("menuitem", { name: "New note" }).click();
  await page.getByRole("textbox", { name: "Untitled" }).fill("Deploy log");
  const body = page.getByRole("textbox", { name: /Write something/ });
  await body.click();
  await body.pressSequentially("Staging failed\nRetry at noon");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  // Hovering a line shows the 💬 in its left margin; clicking it opens the form right under the line.
  const line = page.locator(".cm-line", { hasText: "Staging failed" });
  async function clickMargin() {
    await line.hover();
    const box = await line.boundingBox();
    if (!box) throw new Error("The line has no box");
    await page.mouse.click(box.x - 20, box.y + box.height / 2);
  }
  await clickMargin();
  const composer = page.locator(".cm-comment-composer");
  await composer.getByRole("textbox", { name: /Paste a payload/ }).fill('{"error": "timeout"}');
  await composer.getByRole("button", { name: "Add comment" }).click();
  await expect(composer).toHaveCount(0);
  await expect(line).toHaveAttribute("data-comment-id", /\d+/);
  await expect(body).toHaveText("Staging failedRetry at noon");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  // The 💬 of a commented line opens its comment in the panel, beside the links panel when both are open.
  await page.getByRole("main").getByRole("button", { name: "Links", exact: true }).click();
  await clickMargin();
  const panel = page.getByRole("complementary", { name: "Comments" });
  await expect(panel.getByText('{"error": "timeout"}')).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Links" })).toBeVisible();

  // After a reload the comment is still on its line; taking it off leaves it in the panel.
  await reload(page);
  const reloaded = page.getByRole("complementary", { name: "Comments" });
  await expect(reloaded.getByText('{"error": "timeout"}')).toBeVisible();
  await reloaded.getByRole("button", { name: "Comment options" }).click();
  await page.getByRole("menuitem", { name: "Take off its line" }).click();
  await expect(reloaded.getByRole("region", { name: "Without a line" }).getByText('{"error": "timeout"}')).toBeVisible();
  await expect(page.locator(".cm-comment-line")).toHaveCount(0);

  // The panel writes one too: for the cursor's line, or without a line once that's dropped.
  await page.locator(".cm-line", { hasText: "Staging failed" }).click();
  await reloaded.getByRole("button", { name: "Add a comment" }).click();
  await reloaded.getByRole("button", { name: "Save without a line" }).click();
  await reloaded.getByRole("textbox", { name: /Paste a payload/ }).fill("General remark");
  await reloaded.getByRole("button", { name: "Add comment" }).click();
  await expect(reloaded.getByRole("region", { name: "Without a line" }).getByText("General remark")).toBeVisible();
  await page.locator(".cm-line", { hasText: "Retry at noon" }).click();
  await reloaded.getByRole("button", { name: "Add a comment" }).click();
  await expect(reloaded.getByText("Retry at noon")).toBeVisible();
  await reloaded.getByRole("textbox", { name: /Paste a payload/ }).fill("Ask ops first");
  await reloaded.getByRole("button", { name: "Add comment" }).click();
  await expect(page.locator(".cm-line", { hasText: "Retry at noon" })).toHaveAttribute("data-comment-id", /\d+/);
  await expect(reloaded.getByRole("region", { name: "In the text" }).getByText("Ask ops first")).toBeVisible();
});
