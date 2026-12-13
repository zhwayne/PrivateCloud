import { expect, test } from "@playwright/test";
import { enter, photoCount, PNG } from "./support";

test("相册之间批量移动照片", async ({ page }) => {
  test.setTimeout(90_000);
  await enter(page);
  const suffix = Date.now().toString(36);
  const source = `移动源-${suffix}`;
  const target = `移动目标-${suffix}`;

  await page.goto("/albums");
  for (const title of [source, target]) {
    await page.getByRole("button", { name: "新建相册" }).first().click();
    await page.getByLabel("相册名称").fill(title);
    await page.getByRole("button", { name: "创建" }).click();
    await expect(page.getByText(title, { exact: true })).toBeVisible();
  }

  await page.goto("/photos");
  const before = await photoCount(page);
  await page.locator('input[accept="image/*,video/*"]').setInputFiles({
    name: `相册移动-${suffix}.png`,
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect
    .poll(() => photoCount(page), { timeout: 30_000 })
    .toBe(before + 1);
  await page.reload();
  await page.waitForTimeout(700);
  const tile = page.locator("[data-photo-tile]").first();
  await expect(tile).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "选择", exact: true }).click();
  await tile.click();
  await page.getByRole("button", { name: "添加到相册" }).click();
  await page.getByRole("button", { name: source }).click();
  await expect(page.getByText(/已加入/)).toBeVisible({ timeout: 20_000 });

  await page.goto("/albums");
  await page.getByText(source, { exact: true }).click();
  await expect(page.locator("[data-photo-tile]")).toHaveCount(1, {
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "选择", exact: true }).click();
  await page.locator("[data-photo-tile]").first().click();
  await page.getByRole("button", { name: "更多操作" }).click();
  await page.getByRole("menuitem", { name: "移动到相册…" }).click();
  await page.getByRole("button", { name: target }).click();
  await expect(
    page.getByText(`已移动 1 项到「${target}」`),
  ).toBeVisible({ timeout: 20_000 });

  await page.goto("/albums");
  await page.getByText(target, { exact: true }).click();
  await expect(page.locator("[data-photo-tile]")).toHaveCount(1, {
    timeout: 15_000,
  });

  // 在移动弹窗内新建相册并移动。
  const created = `移动新建-${suffix}`;
  await page.getByRole("button", { name: "选择", exact: true }).click();
  await page.locator("[data-photo-tile]").first().click();
  await page.getByRole("button", { name: "更多操作" }).click();
  await page.getByRole("menuitem", { name: "移动到相册…" }).click();
  await page.getByPlaceholder("新建相册名称").fill(created);
  await page.getByRole("button", { name: "新建", exact: true }).click();
  await expect(page.getByText(`已移动 1 项到「${created}」`)).toBeVisible({
    timeout: 20_000,
  });
  await page.goto("/albums");
  await page.getByText(created, { exact: true }).click();
  await expect(page.locator("[data-photo-tile]")).toHaveCount(1, {
    timeout: 15_000,
  });
});
