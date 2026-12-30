import type { Locator, Page } from "@playwright/test";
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

/** A new note with `text`, saved; returns its editor. */
async function newNote(page: Page, text: string): Promise<Locator> {
  await page.getByRole("button", { name: "Project options" }).click();
  await page.getByRole("menuitem", { name: "New note" }).click();
  const body = page.getByRole("textbox", { name: /Write something/ });
  await body.click();
  await body.pressSequentially(text);
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  return body;
}

test("a comment is written beside its line in comment mode, and stays out of the note's text", async ({ signedInPage: page }) => {
  const body = await newNote(page, "Staging failed\nRetry at noon");

  // Lines take a comment only in comment mode, where clicking one opens the form beside its pin.
  const line = page.locator(".cm-line", { hasText: "Staging failed" });
  const retry = page.locator(".cm-line", { hasText: "Retry at noon" });
  const bar = page.locator("[data-comment-mode]");
  await expect(page.locator(".cm-commentable")).toHaveCount(0);
  await page.locator("[data-comment-mode-toggle]").click();
  await expect(bar).toContainText("Comment mode · Click a line");
  await expect(body).toHaveAttribute("aria-readonly", "true");
  // With no comments yet, the panel stays closed and the text doesn't move.
  await expect(page.getByRole("complementary", { name: "Comments" })).toHaveCount(0);
  await expect(line).toHaveClass(/cm-commentable/);

  // On the keyboard: typing is turned away, arrows pick a line and Enter comments it.
  await page.keyboard.press("x");
  await expect(bar).toContainText("You're commenting · Esc to edit");
  await expect(body).toHaveText("Staging failedRetry at noon");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  const composer = page.locator('[data-comment-float="composer"]');
  const retryField = composer.getByRole("textbox", { name: "Comment for “Retry at noon”" });
  await expect(retryField).toBeFocused();
  await expect(bar).toHaveCount(0);
  // An empty comment moves to the line clicked next; one with text stays and asks to be finished.
  await line.click();
  const field = composer.getByRole("textbox", { name: "Comment for “Staging failed”" });
  await expect(field).toBeFocused();
  await field.fill('{"error": "timeout"}');
  // At its start: the form beside the line above may cover the rest of it.
  await retry.click({ position: { x: 5, y: 5 } });
  await expect(composer.getByText("Save or cancel this comment first.")).toBeVisible();
  await expect(field).toBeFocused();
  await composer.getByRole("button", { name: "Add comment" }).click();
  await expect(composer).toHaveCount(0);
  await expect(line).toHaveAttribute("data-comment-id", /\d+/);
  await expect(body).toHaveText("Staging failedRetry at noon");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(bar).toContainText("Comment added · Pick another line");
  // Esc leaves comment mode, and the text is editable again.
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);
  await expect(page.locator(".cm-commentable")).toHaveCount(0);
  await expect(body).not.toHaveAttribute("aria-readonly", "true");

  // The line's pin (its author's) opens its card beside it; Esc closes it. The panel stays as it was.
  const pin = page.locator(".cm-comment-pin[data-comment-id]");
  await expect(pin).toHaveAttribute("aria-label", /'s comment$/);
  await pin.hover();
  await expect(page.locator('[data-comment-float="preview"]')).toContainText('{"error": "timeout"}');
  await pin.click();
  const card = page.locator('[data-comment-float="card"]');
  await expect(card.getByText('{"error": "timeout"}')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);

  // The comments and links panels open together; after a reload the comment is still on its line,
  // and taking it off leaves it in the panel.
  await page.getByRole("main").getByRole("button", { name: "Links", exact: true }).click();
  await page.locator("[data-note-comments-toggle]").filter({ visible: true }).click();
  await expect(page.getByRole("complementary", { name: "Comments" }).getByText('{"error": "timeout"}')).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Links" })).toBeVisible();
  await reload(page);
  const reloaded = page.getByRole("complementary", { name: "Comments" });
  await expect(reloaded.getByText('{"error": "timeout"}')).toBeVisible();
  await expect(reloaded.getByRole("button", { name: "Comment options" })).toHaveCount(0);
  await reloaded.getByRole("button", { name: "Take off its line" }).click();
  await expect(reloaded.getByRole("region", { name: "Without a line" }).getByText('{"error": "timeout"}')).toBeVisible();
  await expect(page.locator(".cm-comment-line")).toHaveCount(0);

  // The panel writes one too: for the cursor's line, or without a line once that's dropped.
  await page.locator(".cm-line", { hasText: "Staging failed" }).click();
  await reloaded.getByRole("button", { name: "Write a comment" }).click();
  await reloaded.getByRole("button", { name: "Save without a line" }).click();
  await reloaded.getByRole("textbox", { name: /Paste a payload/ }).fill("General remark");
  await reloaded.getByRole("button", { name: "Add comment" }).click();
  await expect(reloaded.getByRole("region", { name: "Without a line" }).getByText("General remark")).toBeVisible();
  await page.locator(".cm-line", { hasText: "Retry at noon" }).click();
  await reloaded.getByRole("button", { name: "Write a comment" }).click();
  await expect(reloaded.getByText("Retry at noon")).toBeVisible();
  await reloaded.getByRole("textbox", { name: "Comment for “Retry at noon”" }).fill("Ask ops first");
  await reloaded.getByRole("button", { name: "Add comment" }).click();
  await expect(page.locator(".cm-line", { hasText: "Retry at noon" })).toHaveAttribute("data-comment-id", /\d+/);
  await expect(reloaded.getByRole("region", { name: "In the text" }).getByText("Ask ops first")).toBeVisible();

  // Joining the commented line into the one above leaves its comment loose, rather than on that
  // line; Undo puts both back.
  await retry.click({ position: { x: 1, y: 5 } });
  await page.keyboard.press("Home");
  await page.keyboard.press("Backspace");
  await expect(page.locator(".cm-line", { hasText: "Staging failedRetry at noon" })).toHaveCount(1);
  await expect(page.locator(".cm-comment-line")).toHaveCount(0);
  await expect(reloaded.getByRole("region", { name: "Without a line" }).getByText("Ask ops first")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(retry).toHaveAttribute("data-comment-id", /\d+/);
  await expect(reloaded.getByRole("region", { name: "In the text" }).getByText("Ask ops first")).toBeVisible();
});

test("on a phone, comment mode starts from the comments drawer: a tap on a line comments it, Done ends it", async ({ signedInPage: page }) => {
  await newNote(page, "Staging failed");
  await page.setViewportSize({ width: 390, height: 844 });

  const line = page.locator(".cm-line", { hasText: "Staging failed" });
  await expect(page.locator(".cm-commentable")).toHaveCount(0);
  await page.getByRole("button", { name: "Comments", exact: true }).click();
  await page.getByRole("button", { name: "Comment a line" }).click();
  // The drawer goes away so the text is free to pick a line; the bar says the mode is on.
  const bar = page.locator("[data-comment-mode]");
  await expect(bar).toContainText("Comment mode · Tap a line");
  await line.click();
  const composer = page.locator('[data-comment-float="composer"]');
  await expect(composer.getByRole("textbox", { name: "Comment for “Staging failed”" })).toBeFocused();
  await composer.getByRole("button", { name: "Cancel" }).click();
  await expect(composer).toHaveCount(0);
  await bar.getByRole("button", { name: "Done" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.locator(".cm-commentable")).toHaveCount(0);
});

test("in comment mode a commented line opens its card, C turns the mode on and off, and Esc closes what's on top first", async ({ signedInPage: page }) => {
  await newNote(page, "Staging failed\n- [ ] Ship it");
  const line = page.locator(".cm-line", { hasText: "Staging failed" });
  const bar = page.locator("[data-comment-mode]");
  const card = page.locator('[data-comment-float="card"]');
  await page.locator("[data-comment-mode-toggle]").click();
  await line.click();
  await page.locator('[data-comment-float="composer"]').getByRole("textbox").fill("Timeout at 30s");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(line).toHaveAttribute("data-comment-id", /\d+/);
  // A task line can't take one: the bar says so.
  await page.locator(".cm-line", { hasText: "Ship it" }).click({ position: { x: 60, y: 5 } });
  await expect(bar).toContainText("don't take comments");

  // The commented line opens its card, not the panel; Esc closes the card, then the mode.
  await line.click({ position: { x: 5, y: 5 } });
  await expect(card).toContainText("Timeout at 30s");
  await expect(page.getByRole("complementary", { name: "Comments" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(bar).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bar).toHaveCount(0);

  // C enters and leaves the mode, unless it would type a "c".
  await page.locator(".cm-content").blur();
  await page.keyboard.press("c");
  await expect(bar).toBeVisible();
  await page.keyboard.press("c");
  await expect(bar).toHaveCount(0);
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.press("c");
  await expect(bar).toHaveCount(0);
  await expect(line).toHaveText("Staging failedc");
});

test("a comment is sent from its form's button, and its card shows its actions once the pointer is over it: edit and delete from there, and the line takes a new one", async ({ signedInPage: page }) => {
  await newNote(page, "Staging failed");
  const line = page.locator(".cm-line", { hasText: "Staging failed" });
  const card = page.locator('[data-comment-float="card"]');
  await page.locator("[data-comment-mode-toggle]").click();
  await line.click();
  // Like the card, the form has no Save/Cancel row: its send button lights up once there's text.
  const composer = page.locator('[data-comment-float="composer"]');
  await expect(composer.getByRole("button", { name: "Add comment" })).toBeDisabled();
  await composer.getByRole("textbox").fill("Timeout at 30s");
  await composer.getByRole("button", { name: "Add comment" }).click();
  await expect(line).toHaveAttribute("data-comment-id", /\d+/);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-comment-mode]")).toHaveCount(0);

  // Opened to read, the card is quiet; over it, its actions show.
  await page.locator(".cm-comment-pin[data-comment-id]").click();
  const edit = card.getByRole("button", { name: "Edit" });
  const actions = edit.locator("..");
  await expect(actions).toHaveCSS("opacity", "0");
  await expect(card.getByRole("button", { name: "Comment options" })).toHaveCount(0);
  await card.hover();
  await expect(actions).toHaveCSS("opacity", "1");

  await edit.click();
  await card.getByRole("textbox").fill("Timeout at 60s");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(card).toContainText("Timeout at 60s");
  await card.hover();
  await card.getByRole("button", { name: "Delete comment" }).click();
  await expect(card).toHaveCount(0);
  await expect(line).not.toHaveAttribute("data-comment-id", /\d+/);

  // The line is free again: a new comment takes it.
  await page.locator("[data-comment-mode-toggle]").click();
  await line.click();
  await composer.getByRole("textbox").fill("Fixed in 1.2");
  await composer.getByRole("button", { name: "Add comment" }).click();
  await expect(line).toHaveAttribute("data-comment-id", /\d+/);
});

test("pins on consecutive lines zigzag; from three on they fold into one, which opens while pointed at, and its cards step through them", async ({ signedInPage: page }) => {
  await newNote(page, "goes here\nanother\nmore\n\nRun migrations\nCheck logs");
  const card = page.locator('[data-comment-float="card"]');
  const composer = page.locator('[data-comment-float="composer"]');
  await page.locator("[data-comment-mode-toggle]").click();
  for (const [text, body] of [["goes here", "One"], ["another", "Two"], ["more", "Three"], ["Run migrations", "Four"], ["Check logs", "Five"]] as const) {
    await page.locator(".cm-line", { hasText: text }).click();
    await composer.getByRole("textbox").fill(body);
    await composer.getByRole("button", { name: "Add comment" }).click();
    await expect(page.locator(".cm-line", { hasText: text })).toHaveAttribute("data-comment-id", /\d+/);
  }
  await page.keyboard.press("Escape");

  // The three fold into one; the pair stays, its second pin moved toward the text.
  const run = page.getByRole("button", { name: "3 comments on these lines" });
  await expect(run).toBeVisible();
  await expect(page.locator(".cm-comment-pin[data-comment-id]")).toHaveCount(2);
  await expect(page.locator(".cm-comment-pin-step")).toHaveCount(1);

  // Pointed at, it opens into its pins; away from it, it folds again.
  await run.hover();
  await expect(page.locator(".cm-comment-pin[data-comment-id]")).toHaveCount(5);
  await page.mouse.move(5, 5);
  await expect(page.locator(".cm-comment-pin[data-comment-id]")).toHaveCount(2);

  // A click opens the first comment's card, which steps through the run; it stays open meanwhile.
  await run.click();
  await expect(card).toContainText("One");
  await expect(card).toContainText("1 of 3 on these lines");
  await card.getByRole("button", { name: "Next comment" }).click();
  await expect(card).toContainText("Two");
  await expect(page.locator(".cm-comment-pin-open")).toHaveCount(1);
  await expect(page.locator(".cm-comment-pin[data-comment-id]")).toHaveCount(5);
});

test("a new note keeps the title typed before its text has loaded", async ({ signedInPage: page }) => {
  // Hold back the note's content so its editor is set up only after the title was typed.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/notes\/\d+$/, async (route) => {
    if (route.request().method() === "GET") await held;
    await route.continue();
  });

  await page.getByRole("button", { name: "Project options" }).click();
  await page.getByRole("menuitem", { name: "New note" }).click();
  await expect(page).toHaveURL(/\/notes\/\d+$/);
  const title = page.getByRole("textbox", { name: "Untitled" });
  await title.fill("Trip plan");
  release();
  const body = page.getByRole("textbox", { name: /Write something/ });
  await expect(body).toBeVisible();
  await expect(title).toBeFocused();
  await body.click();
  await body.pressSequentially("Packing\n- [ ] Passport\nSunscreen");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  await page.getByRole("main").getByRole("button", { name: "My tasks", exact: true }).click();
  await expect(pageTitle(page)).toHaveText("My tasks");
  await expect(taskCheckbox(page, "Passport")).toBeVisible();
  await expect(taskList(page).getByText("Trip plan").first()).toBeVisible();
  await expect(taskList(page).getByText("Untitled", { exact: true })).toHaveCount(0);
});
