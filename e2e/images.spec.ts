// Images: choose or drop a picture, see it in the grid and its project, edit, delete and undo.
import type { Page } from "@playwright/test";
import { chooseView, expect, pageTitle, sidebar, test } from "./support";

test.skip(Boolean(process.env["A1_UI_BASE_URL"]), "needs the local in-memory storage");

const viewerOf = (page: Page) => page.getByRole("dialog", { name: "Image viewer" });

/** Opens the panel where the image is edited, beside the picture. */
async function openDetails(page: Page) {
  await viewerOf(page).getByRole("button", { name: "Details" }).click();
  return viewerOf(page).getByRole("region", { name: "Details" });
}

/** Saves a drawn picture for each caption, the last one newest. */
async function saveImages(page: Page, captions: string[], projectId: number | null): Promise<number[]> {
  const ids: number[] = [];
  for (const [i, caption] of captions.entries()) {
    const [width, height] = i % 2 ? [600, 900] : [1200, 800];
    const base64 = await page.evaluate<string>(`(() => {
      const canvas = Object.assign(document.createElement("canvas"), { width: ${width}, height: ${height} });
      const context = canvas.getContext("2d");
      context.fillStyle = "hsl(${i * 67} 60% 55%)";
      context.fillRect(0, 0, ${width}, ${height});
      return canvas.toDataURL("image/png").replace(/^.*,/, "");
    })()`);
    const bytes = Buffer.from(base64, "base64");
    const reserve = { contentType: "image/png", bytes: bytes.length, width, height, caption, projectId };
    const { image, upload } = await (await page.request.post("/api/images", { data: reserve })).json();
    expect((await fetch(upload.url, { method: "PUT", headers: upload.headers, body: bytes })).status).toBe(200);
    await page.request.post(`/api/images/${image.id}/complete`);
    ids.push(image.id);
  }
  return ids;
}

test("saves a picture from the web and manages it", async ({ signedInPage: page }) => {
  const main = page.getByRole("main");
  const project = await pageTitle(page).innerText();
  await page.goto("/images");
  await expect(pageTitle(page)).toHaveText("Images");
  await expect(main.getByText("No images yet.")).toBeVisible();

  // Over 2000 px wide, so it also proves the picture is scaled down before the upload.
  const png = await page.evaluate<string>(`(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 3000, height: 1500 });
    canvas.getContext("2d").fillRect(0, 0, 1500, 1500);
    return canvas.toDataURL("image/png").replace(/^.*,/, "");
  })()`);
  await main.getByRole("button", { name: "New image" }).click();
  const form = page.getByRole("dialog", { name: "New image" });
  await form.getByLabel("Choose an image").setInputFiles({ name: "a.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await expect(form.getByRole("img", { name: "Chosen image" })).toBeVisible();
  await form.getByLabel("Note (optional)").fill("Blue poster");
  await form.getByLabel("Save to").selectOption({ label: project });
  await form.getByRole("button", { name: "Save image" }).click();

  const tile = main.getByRole("button", { name: "Blue poster" });
  await expect(tile).toBeVisible();
  await expect.poll(() => page.evaluate("document.querySelector('main li img').naturalWidth")).toBe(800);

  await tile.click();
  // The grid shows the thumbnail; the viewer, the picture as it was saved.
  await expect.poll(() => page.evaluate("document.querySelector('[role=dialog] img[alt=\"Blue poster\"]')?.naturalWidth")).toBe(2000);
  const details = await openDetails(page);
  await details.getByLabel("Note (optional)").fill("Red poster");
  // Escape goes back a step at a time: out of the note (which saves it), the panel and the viewer.
  await page.keyboard.press("Escape");
  await expect(details.getByLabel("Note (optional)")).not.toBeFocused();
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await expect(viewerOf(page).getByText("Red poster")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewerOf(page)).toHaveCount(0);
  await expect(main.getByRole("button", { name: "Red poster" })).toBeVisible();

  await sidebar(page).getByRole("button", { name: project }).first().click();
  await main.getByRole("button", { name: "Red poster" }).click();
  await openDetails(page);
  await details.getByRole("button", { name: "Delete image" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete image" }).click();
  await expect(main.getByRole("button", { name: "Red poster" })).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(main.getByRole("button", { name: "Red poster" })).toBeVisible();
});

test("a dropped or pasted picture opens the form", async ({ signedInPage: page }) => {
  await page.goto("/images");
  await expect(pageTitle(page)).toHaveText("Images");
  for (const kind of ["drop", "paste"] as const) {
    await page.evaluate(`(async () => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 30 });
      const blob = await new Promise((resolve) => canvas.toBlob(resolve));
      const data = new DataTransfer();
      data.items.add(new File([blob], "a.png", { type: "image/png" }));
      const init = { bubbles: true, cancelable: true };
      const event = "${kind}" === "drop"
        ? new DragEvent("drop", { ...init, dataTransfer: data })
        : new ClipboardEvent("paste", { ...init, clipboardData: data });
      document.querySelector("[data-list-heading]").dispatchEvent(event);
    })()`);
    const form = page.getByRole("dialog", { name: "New image" });
    await expect(form.getByRole("img", { name: "Chosen image" })).toBeVisible();
    await form.press("Escape");
    await expect(form).toHaveCount(0);
  }
});

test("the paste button takes the copied picture, for phones", async ({ signedInPage: page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/images");
  await page.getByRole("button", { name: "New image" }).click();
  const form = page.getByRole("dialog", { name: "New image" });
  await page.evaluate(`navigator.clipboard.writeText("just text")`);
  await form.getByRole("button", { name: "Paste image" }).click();
  await expect(page.getByText("There is no copied image.")).toBeVisible();
  await page.evaluate(`(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 30 });
    const blob = await new Promise((resolve) => canvas.toBlob(resolve));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  })()`);
  await form.getByRole("button", { name: "Paste image" }).click();
  await expect(form.getByRole("img", { name: "Chosen image" })).toBeVisible();
  await form.getByRole("button", { name: "Save image" }).click();
  await expect(page.getByRole("main").getByRole("button", { name: "Image without a note" })).toBeVisible();
});

test("saving a note doesn't undo a move made on another device", async ({ signedInPage: page }) => {
  const projectId = Number(page.url().split("/").pop());
  const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
  const reserve = { contentType: "image/png", bytes: bytes.length, width: 40, height: 30, caption: "Plan", projectId };
  const { image, upload } = await (await page.request.post("/api/images", { data: reserve })).json();
  expect((await fetch(upload.url, { method: "PUT", headers: upload.headers, body: bytes })).status).toBe(200);
  await page.request.post(`/api/images/${image.id}/complete`);

  await page.goto("/images");
  const main = page.getByRole("main");
  await main.getByRole("combobox", { name: "Filter by place" }).selectOption(String(projectId));
  await main.getByRole("button", { name: "Plan" }).click();
  const details = await openDetails(page);
  await details.getByLabel("Note (optional)").fill("Plan B");
  await expect(details.getByLabel("Save to")).toHaveValue(String(projectId));
  await page.request.patch(`/api/images/${image.id}`, { data: { projectId: null } });
  // It left the project being looked at, but not the open form, which says who will see the note.
  await expect(details.getByLabel("Save to")).not.toHaveValue(String(projectId));
  await expect(details.getByLabel("Note (optional)")).toHaveValue("Plan B");
  // A picture dropped or pasted on the open image isn't for the page behind it.
  await page.evaluate(`(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["x"], "a.png", { type: "image/png" }));
    const init = { bubbles: true, cancelable: true };
    const dialog = document.querySelector("[role=dialog]");
    dialog.dispatchEvent(new DragEvent("drop", { ...init, dataTransfer }));
    dialog.dispatchEvent(new ClipboardEvent("paste", { ...init, clipboardData: dataTransfer }));
  })()`);
  await expect(page.getByRole("dialog", { name: "New image" })).toHaveCount(0);
  const saved = async () => {
    const [now] = await (await page.request.get("/api/images")).json();
    return [now.projectId, now.caption];
  };
  await details.getByLabel("Note (optional)").blur();
  await expect.poll(saved).toEqual([null, "Plan B"]);
  await details.getByLabel("Save to").selectOption(String(projectId));
  await expect.poll(saved).toEqual([projectId, "Plan B"]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(saved).toEqual([null, "Plan B"]);
  await expect(details.getByLabel("Save to")).toHaveValue("");
});

test("an open image closes when another account signs in from another tab", async ({ signedInPage: page, browser }) => {
  const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
  const reserve = { contentType: "image/png", bytes: bytes.length, width: 40, height: 30, caption: "Mine", projectId: null };
  const { image, upload } = await (await page.request.post("/api/images", { data: reserve })).json();
  await fetch(upload.url, { method: "PUT", headers: upload.headers, body: bytes });
  await page.request.post(`/api/images/${image.id}/complete`);
  await page.goto("/images");
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "Mine" }).click();
  const details = await openDetails(page);
  await details.getByLabel("Note (optional)").fill("My draft");

  const own = await page.context().cookies();
  const other = await browser.newContext();
  const signup = await other.request.post(new URL("/api/signup", page.url()).href, { data: { username: `img_other_${Date.now()}`, password: "correct horse 9" } });
  expect(signup.ok()).toBe(true);
  await page.context().addCookies(await other.cookies());
  await page.route("**/api/images", (route) => route.abort()); // even if the new account's images can't load
  await page.evaluate(`document.dispatchEvent(new Event("visibilitychange"))`);
  await expect(details).toHaveCount(0);
  await expect(main.getByRole("button", { name: "Mine" })).toHaveCount(0);
  await page.context().addCookies(own); // the fixture ends with the first account
  await other.close();
});

test("goes through a project's pictures one by one", async ({ signedInPage: page }) => {
  const projectId = Number(page.url().split("/").pop());
  await saveImages(page, ["Private one"], null);
  const [oldest] = await saveImages(page, ["One", "Two", "Three", "Four"], projectId);
  await page.request.post(`/api/projects/${projectId}/tasks`, { data: { title: "Hang them" } });
  await chooseView(page, "Images");
  await page.getByRole("main").getByRole("region", { name: "Images" }).getByRole("button", { name: "Three" }).click();
  const viewer = viewerOf(page);
  const shows = async (position: string, caption: string) => {
    await expect(viewer.getByText(position, { exact: true })).toBeVisible();
    await expect(viewer.getByRole("img", { name: caption })).toBeInViewport({ ratio: 0.99 });
  };
  await shows("2 of 4", "Three");
  await page.keyboard.press("ArrowRight");
  await shows("3 of 4", "Two");
  await viewer.getByRole("button", { name: "Next image" }).click();
  await shows("4 of 4", "One");
  await page.keyboard.press("ArrowRight");
  await shows("4 of 4", "One");
  await page.keyboard.press("ArrowLeft");
  await shows("3 of 4", "Two");

  // One added meanwhile doesn't move you, and one that goes away leaves its place to the next.
  await saveImages(page, ["Five"], projectId);
  await expect(page.locator('main button[aria-label="Five"]')).toBeAttached();
  await shows("3 of 4", "Two");
  const picture = viewer.getByRole("img", { name: "Two" });
  // Once the slide has come to rest, in the middle of the screen.
  await expect.poll(async () => {
    const box = await picture.boundingBox();
    return box && Math.round(box.x + box.width / 2);
  }).toBe(1280 / 2);
  const before = await picture.boundingBox();
  const details = await openDetails(page);
  await expect(details).toBeVisible();
  expect(await picture.boundingBox(), "the panel floats over the picture").toEqual(before);
  // The arrows move the cursor in the note, not the pictures behind.
  await details.getByLabel("Note (optional)").fill("Second");
  await details.getByLabel("Note (optional)").press("ArrowLeft");
  await shows("3 of 4", "Two");
  // The panel stays as you go on, and what you wrote is saved.
  await viewer.getByRole("button", { name: "Previous image" }).click();
  await expect(details.getByLabel("Note (optional)")).toHaveValue("Three");
  await viewer.getByRole("button", { name: "Next image" }).click();
  await expect(details.getByLabel("Note (optional)")).toHaveValue("Second");
  await shows("3 of 4", "Second");
  await details.getByRole("button", { name: "Delete image" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete image" }).click();
  await shows("3 of 3", "One");
  await page.getByRole("button", { name: "Undo" }).click();
  await shows("3 of 4", "Second");
  await page.request.delete(`/api/images/${oldest}`);
  await shows("3 of 3", "Second");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
});

test("the viewer keeps to the pictures the search found", async ({ signedInPage: page }) => {
  await saveImages(page, ["Red chair", "Lamp", "Blue chair"], null);
  await page.goto("/images");
  await page.getByRole("searchbox", { name: "Search images" }).fill("chair");
  await page.getByRole("main").getByRole("button", { name: "Blue chair" }).click();
  await expect(viewerOf(page).getByText("1 of 2")).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(viewerOf(page).getByRole("img", { name: "Red chair" })).toBeInViewport({ ratio: 0.99 });
});

/** A finger's own events: Chromium's ready-made scroll gesture moves nothing on Linux, where CI runs. */
async function swipeLeft(page: Page) {
  const touch = await page.context().newCDPSession(page);
  await touch.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 320, y: 400 }] });
  for (let x = 295; x >= 70; x -= 25) {
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: 400 }] });
  }
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test("a swipe goes to the next picture on a phone", async ({ signedInPage: page }) => {
  await saveImages(page, ["One", "Two", "Three"], null);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/images");
  await page.getByRole("main").getByRole("button", { name: "Three" }).click();
  const viewer = viewerOf(page);
  await expect(viewer.getByText("1 of 3")).toBeVisible();
  await swipeLeft(page);
  await expect(viewer.getByText("2 of 3")).toBeVisible();
  await expect(viewer.getByRole("img", { name: "Two" })).toBeInViewport({ ratio: 0.99 });

  // The details are a sheet from below, like the app's others; closing it saves the note.
  await viewer.getByRole("button", { name: "Details" }).click();
  const sheet = page.getByRole("dialog", { name: "Details" });
  await sheet.getByLabel("Note (optional)").fill("Second");
  await sheet.locator(".ios-sheet-close").click();
  await expect(sheet).toHaveCount(0);
  await expect(viewer.getByText("Second", { exact: true })).toBeVisible();
  // After deleting, you see the picture that took its place.
  await viewer.getByRole("button", { name: "Details" }).click();
  await expect(sheet).toBeVisible();
  await expect(sheet.getByLabel("Note (optional)")).not.toBeFocused();
  await sheet.getByRole("button", { name: "Delete image" }).click();
  await page.getByRole("dialog", { name: "Delete image" }).getByRole("button", { name: "Delete image" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(viewer.getByText("2 of 2")).toBeVisible();
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(viewer).toHaveCount(0);
});
