import { expect, test } from "@playwright/test";
import { enter, photoCount, PNG } from "./support";

test("照片查看器前后切换与键盘导航", async ({ page }) => {
  test.setTimeout(90_000);
  await enter(page);
  await page.goto("/photos");
  const before = await photoCount(page);
  for (let index = 0; index < 2; index++) {
    await page.locator('input[accept="image/*,video/*"]').setInputFiles({
      name: `查看器-${Date.now().toString(36)}-${index}.png`,
      mimeType: "image/png",
      buffer: PNG,
    });
  }
  await expect
    .poll(() => photoCount(page), { timeout: 30_000 })
    .toBe(before + 2);
  await page.reload();
  await page.waitForTimeout(800);

  await page.locator("[data-photo-tile]").first().click();
  const counter = page.getByTestId("viewer-counter");
  await expect(counter).toHaveText(/^1 \/ \d+$/);
  await page.getByRole("button", { name: "下一张" }).click();
  await expect(counter).toHaveText(/^2 \/ \d+$/);
  await page.keyboard.press("ArrowLeft");
  await expect(counter).toHaveText(/^1 \/ \d+$/);
  await page.getByRole("button", { name: "关闭预览" }).click();
  await expect(page.getByTestId("viewer-counter")).toHaveCount(0);
});
