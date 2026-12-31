// The Canvas: a project's images stay where they're put, for everyone and on every device.
import type { Locator, Page } from "@playwright/test";
import { expect, saveImages, test, waitUntilLive } from "./support";

test.skip(Boolean(process.env["A1_UI_BASE_URL"]), "needs the local in-memory storage");

type Place = { x: number; y: number };

const openCanvas = (page: Page) => page.getByRole("main").getByRole("button", { name: /^Canvas/ }).click();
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

  // It opens in the view it was left in.
  await page.reload();
  await expect(tile(page, "Lamp")).toBeVisible();
  expect(await savedPlaces(page)).toEqual(after);
  await page.getByRole("toolbar", { name: "Canvas" }).getByRole("button", { name: "Tidy up" }).click();
  await expect.poll(() => savedPlaces(page)).not.toEqual(after);
});

test("pictures fly from their place in the grid, the first time too", async ({ signedInPage: page }) => {
  await saveImages(page, ["Sofa", "Lamp", "Rug"], Number(page.url().split("/").pop()));
  await expect(page.locator("[data-image-id]")).toHaveCount(3);
  // In the page, to look at the first frame: the flight takes half a second.
  const [before, after] = await page.evaluate<[number[][], number[][]]>(`(async () => {
    const places = () => [...document.querySelectorAll("[data-image-id] [data-flight]")]
      .sort((a, b) => a.parentElement.dataset.imageId - b.parentElement.dataset.imageId)
      .map((element) => {
        for (const flight of element.getAnimations()) { flight.pause(); flight.currentTime = 0; }
        const { x, y, width } = element.getBoundingClientRect();
        return [x, y, width];
      });
    const frame = () => new Promise(requestAnimationFrame);
    const before = places();
    [...document.querySelectorAll("main button")].find((button) => button.textContent.startsWith("Canvas")).click();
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

  await page.getByRole("searchbox", { name: "Search images" }).fill("lamp");
  await expect(tile(page, "Sofa")).toHaveCSS("opacity", "0.15");
  await expect(tile(page, "Lamp")).toHaveCSS("opacity", "1");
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
