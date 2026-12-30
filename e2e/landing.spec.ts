import { expect, test } from "./support.ts";

test("a short scroll and keyboard focus both reveal the next story", async ({ page }) => {
  await page.goto("/");
  const first = page.getByRole("region", { name: "Who’s got the ice?" });
  const cover = page.getByRole("heading", { level: 1 });
  await expect(cover).toBeInViewport();
  await page.mouse.move(200, 200);
  await page.mouse.wheel(0, 120);
  await expect(first).toBeInViewport({ ratio: 0.99 });
  await page.getByRole("navigation").getByRole("button", { name: "All stories" }).click();
  await expect(cover).toBeInViewport();
  await page.getByRole("button", { name: "Next story, Sunday BBQ" }).press("Tab");
  await expect(first.getByRole("button", { name: "Tasks" })).toBeFocused();
  await expect(first).toBeInViewport({ ratio: 0.99 });
});

test("small wheel deltas accumulate in both directions and resizing keeps the same story", async ({ page }) => {
  await page.goto("/");
  const cover = page.getByRole("region", { name: "One less thing on your mind." });
  const first = page.getByRole("region", { name: "Who’s got the ice?" });
  await expect(cover).toBeInViewport();
  await page.mouse.move(200, 200);
  for (let tick = 0; tick < 10; tick++) await page.mouse.wheel(0, 10);
  await expect(first).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(first).toBeInViewport({ ratio: 1 });
  for (let tick = 0; tick < 10; tick++) await page.mouse.wheel(0, -10);
  await expect(cover).toBeInViewport({ ratio: 1 });
});

test("the four examples are interactive and make no account or project writes", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/") && request.method() !== "GET") writes.push(request.url());
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Cambiar a español" }).click();
  const repo = "https://github.com/agustindiazg/a1";
  await expect(page.getByRole("navigation").getByRole("link", { name: "GitHub" })).toHaveAttribute("href", repo);
  await page.getByRole("button", { name: "El asado", exact: true }).click();
  const bbq = page.getByRole("region", { name: "Ejemplo interactivo · Asado del domingo" });
  await expect(bbq).toBeInViewport();
  await bbq.getByRole("button", { name: "Yo llevo" }).click();
  await expect(bbq.getByRole("button", { name: "Dejar de encargarme" })).toHaveAttribute("aria-pressed", "true");
  await bbq.getByRole("button", { name: "Comprar hielo" }).click();
  await expect(page.getByText("¡Ya tenemos hielo!")).toBeVisible();
  await page.getByRole("button", { name: "Siguiente historia, Viaje al sur" }).click();
  const trip = page.getByRole("region", { name: "Ejemplo interactivo · Viaje al sur" });
  await trip.getByRole("button", { name: "Me encargo" }).click();
  await trip.getByRole("button", { name: "Notas" }).click();
  await expect(trip.getByText("Primer día en el sur")).toBeVisible();
  await trip.getByRole("button", { name: "Links" }).click();
  await expect(trip.getByRole("link", { name: "Guía de Bariloche" })).toHaveAttribute(
    "href",
    "https://barilocheturismo.gob.ar/",
  );
  await page.getByRole("navigation").getByRole("button", { name: "Ver todas" }).click();
  await page.getByRole("button", { name: "La obra", exact: true }).click();
  const build = page.getByRole("region", { name: "Ejemplo interactivo · La obra" });
  const outlet = build.getByRole("button", { name: "Revisar el enchufe de la isla" });
  await outlet.click();
  await build.getByRole("button", { name: "Tareas" }).click();
  await expect(outlet).toHaveAttribute("aria-pressed", "true");
  await outlet.click();
  await build.getByRole("button", { name: "Notas" }).click();
  await expect(outlet).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "Siguiente historia, A1 Todo" }).click();
  const work = page.getByRole("region", { name: "Ejemplo interactivo · A1 Todo" });
  const last = work.getByRole("button", { name: "Correr los tests" });
  await last.click();
  await expect(page.getByText("¡Todo listo para abrir el PR!")).toBeVisible();
  await work.getByRole("button", { name: "3/3" }).click();
  await expect(last).toBeHidden();
  await work.getByRole("button", { name: "3/3" }).click();
  await last.click();
  await expect(work.getByRole("button", { name: "2/3" })).toBeVisible();
  await work.getByRole("button", { name: "Links" }).click();
  await expect(work.getByRole("link", { name: "A1 Todo en GitHub" })).toHaveAttribute("href", repo);
  await page.getByRole("navigation").getByRole("button", { name: "Ver todas" }).click();
  await page.getByRole("button", { name: "El asado", exact: true }).click();
  await expect(bbq.getByRole("button", { name: "Comprar hielo" })).toHaveAttribute("aria-pressed", "true");
  await bbq.getByRole("button", { name: "Reiniciar este ejemplo" }).click();
  await expect(bbq.getByRole("button", { name: "Comprar hielo" })).toHaveAttribute("aria-pressed", "false");
  expect(writes).toEqual([]);
});
