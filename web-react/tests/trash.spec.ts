import { expect, test } from "@playwright/test";
import { enter } from "./support";

test("回收站恢复与永久删除", async ({ page }) => {
  test.setTimeout(90_000);
  await enter(page);
  const name = `回收回归-${Date.now().toString(36)}.txt`;
  await page.locator('#main-content input[type="file"]').first().setInputFiles({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from("回收站验收内容\n".repeat(20)),
  });
  const fileRow = page.locator("[data-row-index]").filter({ hasText: name });
  await expect(fileRow).toBeVisible({ timeout: 30_000 });
  await fileRow.click();
  await page.getByRole("button", { name: /删除$/ }).click();
  await page.getByRole("button", { name: "移到回收站" }).click();
  await expect(fileRow).toHaveCount(0);

  await page.goto("/trash");
  const trashRow = page.locator("[data-trash-index]").filter({ hasText: name });
  await expect(trashRow).toBeVisible({ timeout: 15_000 });
  await trashRow.click();
  await page.getByRole("button", { name: "恢复", exact: true }).click();
  await expect(page.getByText(/已恢复/)).toBeVisible({ timeout: 20_000 });

  await page.goto("/files");
  await expect(
    page.locator("[data-row-index]").filter({ hasText: name }),
  ).toBeVisible({ timeout: 20_000 });

  await page.locator("[data-row-index]").filter({ hasText: name }).click();
  await page.getByRole("button", { name: /删除$/ }).click();
  await page.getByRole("button", { name: "移到回收站" }).click();
  await page.goto("/trash");
  await expect(trashRow).toBeVisible({ timeout: 15_000 });
  await trashRow.click();
  await page.getByRole("button", { name: /永久删除/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "永久删除" }).click();
  await expect(page.getByText(`已永久删除 1 项`)).toBeVisible({ timeout: 20_000 });
  await expect(trashRow).toHaveCount(0, { timeout: 15_000 });
});

test("同名文件占用时恢复保留在回收站并提示冲突", async ({ page }) => {
  test.setTimeout(90_000);
  await enter(page);
  const name = `冲突恢复-${Date.now().toString(36)}.txt`;
  const upload = async () => {
    await page.locator('#main-content input[type="file"]').first().setInputFiles({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from("同名冲突内容\n".repeat(20)),
    });
    await expect(
      page.locator("[data-row-index]").filter({ hasText: name }),
    ).toBeVisible({ timeout: 30_000 });
  };

  await upload();
  await page.locator("[data-row-index]").filter({ hasText: name }).click();
  await page.getByRole("button", { name: /删除$/ }).click();
  await page.getByRole("button", { name: "移到回收站" }).click();
  await page.goto("/trash");
  const trashRow = page.locator("[data-trash-index]").filter({ hasText: name });
  await expect(trashRow).toBeVisible({ timeout: 15_000 });

  // 回收站中的同名项不占用唯一索引，可再次上传同名文件。
  await page.goto("/files");
  await upload();
  await page.goto("/trash");
  await trashRow.click();
  await page.getByRole("button", { name: "恢复", exact: true }).click();
  await expect(page.getByText(/同名冲突|已恢复 0 项/)).toBeVisible({
    timeout: 20_000,
  });
  await expect(trashRow).toBeVisible({ timeout: 15_000 });
});
