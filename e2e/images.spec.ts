// Images: choose or drop a picture, see it in the grid and its project, edit, delete and undo.
import { expect, pageTitle, sidebar, test } from "./support";

test.skip(Boolean(process.env["A1_UI_BASE_URL"]), "needs the local in-memory storage");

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
  await expect.poll(() => page.evaluate("document.querySelector('main li img').naturalWidth")).toBe(2000);

  await tile.click();
  const details = page.getByRole("dialog", { name: "Image" });
  await details.getByLabel("Note (optional)").fill("Red poster");
  await details.getByRole("button", { name: "Save", exact: true }).click();
  await expect(main.getByRole("button", { name: "Red poster" })).toBeVisible();

  await sidebar(page).getByRole("button", { name: project }).first().click();
  await main.getByRole("region", { name: "Images" }).getByRole("button", { name: "Red poster" }).click();
  await details.getByRole("button", { name: "Delete image" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete image" }).click();
  await expect(main.getByRole("region", { name: "Images" })).toHaveCount(0);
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
  await page.request.patch(`/api/images/${image.id}`, { data: { projectId: null } });
  // It left the project being looked at, and the open form with it.
  await expect(page.getByRole("dialog", { name: "Image" })).toHaveCount(0);

  await main.getByRole("combobox", { name: "Filter by place" }).selectOption("all");
  await main.getByRole("button", { name: "Plan" }).click();
  const details = page.getByRole("dialog", { name: "Image" });
  const listed = page.waitForResponse((r) => r.url().endsWith("/api/images") && r.request().method() === "GET");
  await page.request.patch(`/api/images/${image.id}`, { data: { projectId } });
  await listed;
  await expect(details.getByLabel("Save to")).toHaveValue(String(projectId)); // it says who will see the note
  // A file dropped on the open image isn't for the page behind it.
  await page.evaluate(`(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["x"], "a.png", { type: "image/png" }));
    document.querySelector("[role=dialog]").dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  })()`);
  await expect(page.getByRole("dialog", { name: "New image" })).toHaveCount(0);
  await details.getByLabel("Note (optional)").fill("Plan B");
  await details.getByRole("button", { name: "Save", exact: true }).click();
  await expect(main.getByRole("button", { name: "Plan B" })).toBeVisible();
  const [saved] = await (await page.request.get("/api/images")).json();
  expect(saved.projectId).toBe(projectId);
});
