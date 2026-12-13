import { expect, test } from "@playwright/test";
import { enter, photoCount, PNG } from "./support";

test("相册设置封面", async ({ page }) => {
  test.setTimeout(90_000);
  await enter(page);
  const suffix = Date.now().toString(36);
  const album = `封面相册-${suffix}`;

  await page.goto("/albums");
  await page.getByRole("button", { name: "新建相册" }).first().click();
  await page.getByLabel("相册名称").fill(album);
  await page.getByRole("button", { name: "创建" }).click();
  await expect(page.getByText(album, { exact: true })).toBeVisible();

  await page.goto("/photos");
  const before = await photoCount(page);
  await page.locator('input[accept="image/*,video/*"]').setInputFiles({
    name: `封面照片-${suffix}.png`,
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect
    .poll(() => photoCount(page), { timeout: 30_000 })
    .toBe(before + 1);
  await page.reload();
  await page.waitForTimeout(700);
  await page.getByRole("button", { name: "选择", exact: true }).click();
  await page.locator("[data-photo-tile]").first().click();
  await page.getByRole("button", { name: "添加到相册" }).click();
  await page.getByRole("button", { name: album }).click();
  await expect(page.getByText(/已加入/)).toBeVisible({ timeout: 20_000 });

  await page.goto("/albums");
  await page.getByText(album, { exact: true }).click();
  await expect(page.locator("[data-photo-tile]")).toHaveCount(1, {
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "选择", exact: true }).click();
  await page.locator("[data-photo-tile]").first().click();
  await page.getByRole("button", { name: "更多操作" }).click();
  await page.getByRole("menuitem", { name: "设为封面" }).click();
  await expect(page.getByText("已设为相册封面")).toBeVisible({
    timeout: 15_000,
  });

  const cover = await page.evaluate(async (title) => {
    const response = await fetch("/api/v1/albums");
    const data = (await response.json()) as {
      items: { title: string; cover: string | null }[];
    };
    return data.items.find((item) => item.title === title)?.cover ?? null;
  }, album);
  expect(cover).toBeTruthy();
});
