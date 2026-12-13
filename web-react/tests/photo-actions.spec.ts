import { expect, test } from "@playwright/test";
import { enter, photoCount, PNG } from "./support";

test("照片收藏与归档筛选", async ({ page }) => {
  test.setTimeout(90_000);
  await enter(page);
  await page.goto("/photos");
  const before = await photoCount(page);
  await page.locator('input[accept="image/*,video/*"]').setInputFiles({
    name: `筛选照片-${Date.now().toString(36)}.png`,
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect
    .poll(() => photoCount(page), { timeout: 30_000 })
    .toBe(before + 1);
  await page.reload();
  await page.waitForTimeout(800);

  const selectPhoto = async () => {
    await page.getByRole("button", { name: "选择", exact: true }).click();
    await page.locator("[data-photo-tile]").first().click();
  };

  await selectPhoto();
  await page.getByRole("button", { name: "收藏", exact: true }).click();
  await expect(page.getByText("已收藏 1 项")).toBeVisible({ timeout: 15_000 });

  await page.goto("/photos/favorites");
  await expect(page.locator("[data-photo-tile]")).toHaveCount(1, {
    timeout: 15_000,
  });
  await selectPhoto();
  await page.getByRole("button", { name: "取消收藏", exact: true }).click();
  await expect(page.getByText("已取消收藏 1 项")).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.locator("[data-photo-tile]")).toHaveCount(0, {
    timeout: 15_000,
  });

  await page.goto("/photos");
  await selectPhoto();
  await page.getByRole("button", { name: "归档", exact: true }).click();
  await expect(page.getByText("已归档 1 项")).toBeVisible({ timeout: 15_000 });
  await page.goto("/photos/archive");
  await expect(page.locator("[data-photo-tile]")).toHaveCount(1, {
    timeout: 15_000,
  });
});
