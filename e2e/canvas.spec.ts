// The Canvas: over the whole screen, a project's images stay where they're put, for everyone and on every device.
import type { Locator, Page } from "@playwright/test";
import { expect, saveImages, test, waitUntilLive } from "./support";

test.skip(Boolean(process.env["A1_UI_BASE_URL"]), "needs the local in-memory storage");

type Place = { x: number; y: number };

const openCanvas = (page: Page) => page.getByRole("main").getByRole("button", { name: /^Canvas/ }).click();
const stage = (page: Page) => page.getByRole("dialog", { name: /^Images: / });
const board = (page: Page) => page.getByRole("group", { name: "Canvas: drag images" });
const tile = (page: Page, caption: string) => board(page).getByRole("button", { name: caption, exact: true });

async function savedPlaces(page: Page): Promise<Record<string, Place>> {
  const images: { caption: string; board: Place }[] = await (await page.request.get("/api/images")).json();
  return Object.fromEntries(images.map(({ caption, board: { x, y } }) => [caption, { x, y }]));
}

async function centerOf(of: Locator): Promise<Place> {
  const box = await of.boundingBox();
  if (!box) throw new Error("it isn't on screen");
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

/** Once it has stopped moving. */
async function restingPlace(of: Locator): Promise<Place> {
  await of.evaluate("(element) => new Promise((done) => setTimeout(done, 550))");
  return centerOf(of);
}

async function dragBy(page: Page, of: Locator, by: Place): Promise<void> {
  const from = await centerOf(of);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 6 });
  await page.mouse.up();
}

test("images stay where they're put, on another device too, and undo takes them back", async ({ signedInPage: page, browser }) => {
  const projectId = Number(page.url().split("/").pop());
  await saveImages(page, ["Sofa", "Lamp", "Rug"], projectId);
  await openCanvas(page);
  const start = await restingPlace(tile(page, "Lamp"));
  const before = await savedPlaces(page);

  const elsewhere = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 1280, height: 720 } });
  const other = await elsewhere.newPage();
  await other.goto(page.url());
  await waitUntilLive(other);
  await openCanvas(other);
  expect(await restingPlace(tile(other, "Lamp"))).toEqual(start);

  await dragBy(page, tile(page, "Lamp"), { x: 90, y: 150 });
  const moved = { x: start.x + 90, y: start.y + 150 };
  const farFrom = async (of: Locator) => {
    const now = await centerOf(of);
    return Math.hypot(now.x - moved.x, now.y - moved.y);
  };
  await expect.poll(() => farFrom(tile(page, "Lamp")), "within a rounded pixel").toBeLessThan(2);
  await expect.poll(() => farFrom(tile(other, "Lamp"))).toBeLessThan(2);
  const after = await savedPlaces(page);
  expect({ ...after, Lamp: before["Lamp"] }).toEqual(before);
  expect(after["Lamp"]).not.toEqual(before["Lamp"]);
  await elsewhere.close();

  await page.getByRole("toolbar", { name: "Canvas" }).getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => savedPlaces(page)).toEqual(before);
  await page.getByRole("toolbar", { name: "Canvas" }).getByRole("button", { name: "Redo" }).click();
  await expect.poll(() => savedPlaces(page)).toEqual(after);

  await page.reload();
  await openCanvas(page);
  await expect(tile(page, "Lamp")).toBeVisible();
  expect(await savedPlaces(page)).toEqual(after);
  await page.getByRole("toolbar", { name: "Canvas" }).getByRole("button", { name: "Tidy up" }).click();
  await expect.poll(() => savedPlaces(page)).not.toEqual(after);
});

test("it covers the whole screen, always opens on the board and closes with its button or Escape", async ({ signedInPage: page }) => {
  await saveImages(page, ["Sofa", "Lamp"], Number(page.url().split("/").pop()));
  await openCanvas(page);
  await expect(tile(page, "Lamp")).toBeVisible();
  expect(await stage(page).boundingBox()).toEqual({ x: 0, y: 0, ...page.viewportSize() });
  await stage(page).getByRole("button", { name: "Grid" }).click();
  await expect(board(page)).toHaveCount(0);
  await stage(page).getByRole("button", { name: "Close" }).click();
  await expect(stage(page)).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole("main").getByRole("button", { name: "Lamp" })).toBeVisible();
  await expect(stage(page), "a project always opens on its page").toHaveCount(0);
  await openCanvas(page);
  await expect(tile(page, "Lamp"), "it was left as a grid").toBeVisible();
  await stage(page).getByRole("button", { name: "Grid" }).click();
  await expect(board(page)).toHaveCount(0);
  await stage(page).getByRole("button", { name: "Lamp" }).click();
  const viewer = page.getByRole("dialog", { name: "Image viewer" });
  await expect(viewer).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(stage(page), "only the picture closes").toBeVisible();

  await stage(page).getByRole("button", { name: "Canvas", exact: true }).click();
  await tile(page, "Lamp").click();
  await page.keyboard.press("Escape");
  await expect(stage(page), "Escape lets go of the picture first").toBeVisible();
  await page.keyboard.press("Escape");
  await expect(stage(page)).toHaveCount(0);

  await page.goto("/images");
  await expect(page.getByRole("main").getByRole("button", { name: "Lamp" })).toBeVisible();
  await openCanvas(page);
  await expect(tile(page, "Lamp"), "the only project with images opens at once").toBeVisible();
});

test("from all the images it opens the Canvas you choose, private images too", async ({ signedInPage: page }) => {
  await saveImages(page, ["Sofa"], Number(page.url().split("/").pop()));
  const garden: { id: number } = await (await page.request.post("/api/projects", { data: { name: "Garden" } })).json();
  await saveImages(page, ["Fern"], garden.id);
  await saveImages(page, ["Secret"], null);
  await page.goto("/images");
  await openCanvas(page);
  await page.getByRole("menuitem", { name: "Garden" }).click();
  await expect(tile(page, "Fern")).toBeVisible();
  await expect(board(page).locator("[data-image-id]")).toHaveCount(1);
  await stage(page).getByRole("button", { name: "Close" }).click();

  await page.getByRole("combobox", { name: "Filter by place" }).selectOption({ label: "Garden" });
  await openCanvas(page);
  await expect(tile(page, "Fern"), "the one it shows").toBeVisible();
  await stage(page).getByRole("button", { name: "Close" }).click();

  // What's pasted or dropped there is for that project, not for the page behind.
  await page.getByRole("combobox", { name: "Filter by place" }).selectOption({ label: "All images" });
  await openCanvas(page);
  await page.getByRole("menuitem", { name: "Garden" }).click();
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
      document.querySelector("[role=dialog] [data-image-id]").dispatchEvent(event);
    })()`);
    const form = page.getByRole("dialog", { name: "New image" });
    await expect(form.getByRole("img", { name: "Chosen image" }), kind).toBeVisible();
    await expect(form.getByLabel("Save to")).toHaveValue(String(garden.id));
    await form.press("Escape");
    await expect(form).toHaveCount(0);
  }
  await stage(page).getByRole("button", { name: "Close" }).click();
  await page.getByRole("combobox", { name: "Filter by place" }).selectOption({ label: "Private" });
  await openCanvas(page);
  await expect(tile(page, "Secret")).toBeVisible();
  await expect(board(page).locator("[data-image-id]")).toHaveCount(1);
  const before = await savedPlaces(page);
  await dragBy(page, tile(page, "Secret"), { x: 60, y: 40 });
  await expect.poll(async () => (await savedPlaces(page))["Secret"]).not.toEqual(before["Secret"]);
});

test("a picture is added from the board and the grid, and the board shows it", async ({ signedInPage: page }) => {
  await saveImages(page, ["Sofa", "Lamp"], Number(page.url().split("/").pop()));
  await openCanvas(page);
  const composer = page.getByRole("dialog", { name: "New image" });
  const png = Buffer.from(await page.evaluate<string>(`(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 600, height: 400 });
    canvas.getContext("2d").fillRect(0, 0, 600, 400);
    return canvas.toDataURL("image/png").replace(/^.*,/, "");
  })()`), "base64");
  const add = async (note: string) => {
    await stage(page).getByRole("button", { name: "New image" }).click();
    await composer.getByLabel("Choose an image").setInputFiles({ name: "rug.png", mimeType: "image/png", buffer: png });
    await composer.getByLabel("Note (optional)").fill(note);
    await composer.getByRole("button", { name: "Save image" }).click();
    await expect(composer).toHaveCount(0);
  };
  // Far from everything, so the board has to come back to it.
  await board(page).hover({ position: { x: 20, y: 400 } });
  await page.mouse.wheel(3000, 2000);
  await expect(tile(page, "Lamp")).not.toBeInViewport();
  await add("Rug");
  await expect(tile(page, "Rug")).toBeInViewport({ ratio: 0.99 });
  await expect(tile(page, "Rug")).toHaveAttribute("aria-pressed", "true");

  await stage(page).getByRole("button", { name: "Grid" }).click();
  await stage(page).getByRole("button", { name: "New image" }).click();
  await page.keyboard.press("Escape");
  await expect(composer).toHaveCount(0);
  await expect(stage(page), "only the form closes").toBeVisible();
  await add("Chair");
  await expect(stage(page).getByRole("button", { name: "Chair" })).toBeVisible();
});

test("pictures fly from their place in the grid", async ({ signedInPage: page }) => {
  await saveImages(page, ["Sofa", "Lamp", "Rug"], Number(page.url().split("/").pop()));
  await openCanvas(page);
  await stage(page).getByRole("button", { name: "Grid" }).click();
  await expect(stage(page).locator("[data-image-id]")).toHaveCount(3);
  // In the page, to look at the first frame: the flight takes half a second.
  const [before, after] = await page.evaluate<[number[][], number[][]]>(`(async () => {
    const places = () => [...document.querySelectorAll("[role=dialog] [data-image-id] [data-flight]")]
      .sort((a, b) => a.parentElement.dataset.imageId - b.parentElement.dataset.imageId)
      .map((element) => {
        for (const flight of element.getAnimations()) { flight.pause(); flight.currentTime = 0; }
        const { x, y, width } = element.getBoundingClientRect();
        return [x, y, width];
      });
    const frame = () => new Promise(requestAnimationFrame);
    // They may still be flying to the grid.
    await frame();
    await frame();
    await Promise.all(document.getAnimations().map((flight) => flight.finished));
    const before = places();
    [...document.querySelectorAll("[role=dialog] button")].find((button) => button.textContent.startsWith("Canvas")).click();
    await frame();
    await frame();
    return [before, places()];
  })()`);
  expect(before).toHaveLength(3);
  after.flat().forEach((value, i) => { expect(value).toBeCloseTo(before.flat()[i] ?? NaN, 0); });
});

test("several images move together, and a double click opens one", async ({ signedInPage: page }) => {
  const projectId = Number(page.url().split("/").pop());
  await saveImages(page, ["Sofa", "Lamp", "Rug"], projectId);
  await openCanvas(page);
  await restingPlace(tile(page, "Lamp"));
  const before = await savedPlaces(page);
  await tile(page, "Sofa").click();
  await tile(page, "Rug").click({ modifiers: ["Shift"] });
  await page.keyboard.press("ArrowRight");
  const at = (name: string, dx = 0) => ({ x: (before[name]?.x ?? 0) + dx, y: before[name]?.y });
  await expect.poll(() => savedPlaces(page)).toEqual({ Sofa: at("Sofa", 10), Rug: at("Rug", 10), Lamp: at("Lamp") });

  await tile(page, "Lamp").dblclick();
  const viewer = page.getByRole("dialog", { name: "Image viewer" });
  await expect(viewer.getByRole("img", { name: "Lamp" })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(tile(page, "Lamp")).toBeVisible();
});

test("on a phone a finger moves around, holding an image picks it up and a tap opens it", async ({ signedInPage: page }) => {
  const projectId = Number(page.url().split("/").pop());
  await saveImages(page, ["Sofa", "Lamp", "Rug"], projectId);
  await page.setViewportSize({ width: 390, height: 844 });
  const canvas = await page.getByRole("main").getByRole("button", { name: /^Canvas/ }).boundingBox();
  const dock = await page.locator(".mobile-glass-dock").boundingBox();
  expect((canvas?.y ?? 0) + (canvas?.height ?? 0), "its button floats just above the dock").toBeCloseTo((dock?.y ?? 0) - 12, -1);
  await openCanvas(page);
  const lamp = tile(page, "Lamp");
  const start = await restingPlace(lamp);
  const before = await savedPlaces(page);
  const finger = await page.context().newCDPSession(page);
  await finger.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", at?: Place) =>
    finger.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [at] : [] });
  const slide = async (from: Place, hold: number) => {
    await touch("touchStart", from);
    await page.waitForTimeout(hold);
    for (const step of [10, 25, 40]) await touch("touchMove", { x: from.x + step, y: from.y + step * 2 });
    await touch("touchEnd");
  };

  await slide(start, 0);
  const panned = await restingPlace(lamp);
  expect(Math.hypot(panned.x - start.x - 40, panned.y - start.y - 80), "within a rounded pixel").toBeLessThan(2);
  expect(await savedPlaces(page)).toEqual(before);

  await slide(await centerOf(lamp), 450);
  await expect.poll(async () => (await savedPlaces(page))["Lamp"]).not.toEqual(before["Lamp"]);
  expect((await savedPlaces(page))["Rug"]).toEqual(before["Rug"]);

  await touch("touchStart", await restingPlace(lamp));
  await touch("touchEnd");
  await expect(page.getByRole("dialog", { name: "Image viewer" })).toBeVisible();
});
