import { expect, test } from "@playwright/test";
import { enter, photoCount, PNG } from "./support";

test("搜索结果批量选择与移到回收站", async ({ page }) => {
  await enter(page);
  const suffix = Date.now().toString(36);
  const prefix = `搜索批量-${suffix}`;
  // 独立子目录让两个样本都能进入虚拟列表的首屏。
  const folder = "检索样本-" + suffix;
  await page.getByRole("button", { name: "新建文件夹" }).click();
  await page.getByRole("textbox", { name: "名称" }).fill(folder);
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await page.getByText(folder, { exact: true }).dblclick();
  await expect(
    page.getByRole("navigation", { name: "目录路径" }),
  ).toContainText(folder);
  for (const part of ["甲", "乙"]) {
    await page
      .locator('#main-content input[type="file"]')
      .first()
      .setInputFiles({
        name: `${prefix}-${part}.txt`,
        mimeType: "text/plain",
        buffer: Buffer.from("搜索结果内容\n".repeat(20)),
      });
    await expect(
      page
        .locator("[data-row-index]")
        .filter({ hasText: `${prefix}-${part}.txt` }),
    ).toBeVisible({ timeout: 30_000 });
  }

  await page.goto("/search");
  await page
    .getByRole("textbox", { name: "搜索文件、照片与相册" })
    .fill(prefix);
  const boxes = page.getByRole("checkbox", { name: /选择 搜索批量/ });
  await expect(boxes).toHaveCount(2, { timeout: 15_000 });
  await boxes.nth(0).click();
  await boxes.nth(1).click();
  await expect(page.getByText("已选 2 项")).toBeVisible();
  await page.getByRole("button", { name: "移到回收站" }).first().click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "移到回收站" })
    .click();
  await expect(page.getByText("没有找到匹配的文件")).toBeVisible({
    timeout: 20_000,
  });
});

test("照片搜索结果接入服务端选择", async ({ page }) => {
  await enter(page);
  const suffix = Date.now().toString(36);
  const name = `搜索照片-${suffix}.png`;
  await page.goto("/photos");
  const before = await photoCount(page);
  await page.locator('input[accept="image/*,video/*"]').setInputFiles({
    name,
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect
    .poll(() => photoCount(page), { timeout: 30_000 })
    .toBe(before + 1);
  await page.goto("/search");
  await page
    .getByRole("textbox", { name: "搜索文件、照片与相册" })
    .fill(`搜索照片-${suffix}`);
  await page.getByRole("tab", { name: /照片/ }).click();
  const tile = page.locator("[data-photo-tile]").first();
  await expect(tile).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "选择", exact: true }).click();
  await tile.click();
  await expect(page.getByText("已选 1 项")).toBeVisible();
  await page.getByRole("button", { name: "取消选择" }).click();
  await expect(page.getByText("已选 1 项")).toHaveCount(0);
});
