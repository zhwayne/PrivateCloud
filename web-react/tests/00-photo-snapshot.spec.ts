import { expect, test } from "@playwright/test";
import { enter, photoCount, PNG } from "./support";

test("照片确认固定快照，新增项目触发 412，恢复和清空按确认数量执行", async ({
  page,
}) => {
  test.setTimeout(90000);
  await enter(page);
  const before = await photoCount(page);
  expect(before).toBe(0);
  const upload = async (index: number) => {
    const count = await photoCount(page);
    await page.locator('input[accept="image/*,video/*"]').setInputFiles({
      name: `快照样本-${index}.png`,
      mimeType: "image/png",
      buffer: PNG,
    });
    await expect.poll(() => photoCount(page)).toBe(count + 1);
  };
  await page.goto("/photos");
  await upload(1);
  await upload(2);
  await page.reload();
  const tiles = page.locator("[data-photo-tile]");
  await expect(tiles.first()).toBeVisible();
  await page.keyboard.press("Meta+a");
  await expect(page.getByText(`已选 ${before + 2} 项`)).toBeVisible();
  const remove = page.getByRole("button", { name: "删除", exact: true });
  const dialog = page.getByRole("dialog");
  await remove.click();
  await expect(dialog).toContainText(`将 ${before + 2} 项照片移到回收站`);
  const other = await page.context().newPage();
  await other.goto("/photos");
  await other
    .locator('input[accept="image/*,video/*"]')
    .setInputFiles({
      name: "确认后新增.png",
      mimeType: "image/png",
      buffer: PNG,
    });
  await expect.poll(() => photoCount(other)).toBe(before + 3);
  await other.close();
  const conflict = page.waitForResponse(
    (r) =>
      r.url().includes("photo-selection?") && r.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "移到回收站" }).click();
  expect((await conflict).status()).toBe(412);
  await expect(
    page.getByText("照片范围已变化，请重新确认后操作"),
  ).toBeVisible();
  expect(await photoCount(page)).toBe(before + 3);

  // 只对本场景创建的样本执行恢复和清空。独立运行时图库和回收站均从零开始。

  await page.goto("/photos/trash");
  await expect(page.getByText("回收站是空的")).toBeVisible();
  for (const restore of [true, false]) {
    await page.goto("/photos");
    await page.getByRole("button", { name: "选择", exact: true }).click();
    await tiles.first().click();
    await tiles.nth(2).click({ modifiers: ["Shift"] });
    await expect(page.getByText("已选 3 项")).toBeVisible();
    await remove.click();
    await dialog.getByRole("button", { name: "移到回收站" }).click();
    await expect.poll(() => photoCount(page)).toBe(0);
    await page.goto("/photos/trash");
    await expect(tiles).toHaveCount(3);
    await page
      .getByRole("button", { name: restore ? "恢复全部" : "清空回收站" })
      .click();
    await expect(dialog).toContainText("3 项照片");
    if (!restore) await expect(dialog).toContainText("不可撤销");
    await dialog
      .getByRole("button", { name: restore ? "全部恢复" : "永久删除" })
      .click();
    await expect(page.getByText("回收站是空的")).toBeVisible();
    expect(await photoCount(page)).toBe(restore ? 3 : 0);
  }
});
