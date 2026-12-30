import { expect, newTaskBox, openTaskBox, reload, taskCheckbox, test, waitUntilLive } from "./support.ts";

test("a task created and checked offline syncs once with its server id after reconnecting", async ({
  signedInPage: page,
}) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/(projects\/\d+\/tasks|tasks\/-?\d+)$/.test(path)) {
      writes.push(`${request.method()} ${path}`);
    }
  });

  const status = page
    .getByRole("status")
    .filter({ hasText: /Offline/ })
    .first();
  await page.context().setOffline(true);
  try {
    await expect(status).toBeVisible();
    await (await openTaskBox(page)).fill("Pack charger");
    await newTaskBox(page).press("Enter");
    await expect(status).toHaveText("Offline · 1");
    await taskCheckbox(page, "Pack charger").check();
    await expect(status).toHaveText("Offline · 2");
    expect(writes).toEqual([]);
  } finally {
    await page.context().setOffline(false);
  }

  await waitUntilLive(page);
  await reload(page);
  await expect(taskCheckbox(page, "Pack charger")).toBeChecked();
  expect(writes).toEqual([
    expect.stringMatching(/^POST \/api\/projects\/\d+\/tasks$/),
    expect.stringMatching(/^PATCH \/api\/tasks\/\d+$/),
  ]);
});
