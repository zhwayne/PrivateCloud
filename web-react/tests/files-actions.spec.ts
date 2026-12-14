import { expect, test } from "@playwright/test";
import { enter } from "./support";

test("文件复制到其它文件夹", async ({ page }) => {
  test.setTimeout(90_000);
  await enter(page);
  const suffix = Date.now().toString(36);
  const source = `复制源-${suffix}`;
  const target = `复制目标-${suffix}`;
  const file = `待复制-${suffix}.txt`;

  for (const title of [source, target]) {
    await page.getByRole("button", { name: "新建文件夹" }).click();
    await page.getByLabel("名称").fill(title);
    await page.getByRole("button", { name: "创建" }).click();
    await expect(page.getByText(title, { exact: true })).toBeVisible();
  }

  await page.getByText(source, { exact: true }).dblclick();
  await expect(
    page.getByRole("navigation", { name: "目录路径" }),
  ).toContainText(source);
  await page
    .locator('#main-content input[type="file"]')
    .first()
    .setInputFiles({
      name: file,
      mimeType: "text/plain",
      buffer: Buffer.from("复制验收内容\n".repeat(20)),
    });
  const row = page.locator("[data-row-index]").filter({ hasText: file });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "复制到…" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: new RegExp(target) })
    .click();
  await page.getByRole("button", { name: "复制到这里" }).click();
  await expect(page.getByText(/已复制 1 项/)).toBeVisible({ timeout: 20_000 });

  await page.goto("/files");
  await page.getByText(target, { exact: true }).dblclick();
  await expect(
    page.locator("[data-row-index]").filter({ hasText: file }),
  ).toBeVisible({ timeout: 15_000 });
});

test("文件通过目录选择器移动到其它文件夹", async ({ page }) => {
  test.setTimeout(90_000);
  await enter(page);
  const suffix = Date.now().toString(36);
  const source = `移动源目录-${suffix}`;
  const target = `移动目标目录-${suffix}`;
  const file = `待移动-${suffix}.txt`;

  for (const title of [source, target]) {
    await page.getByRole("button", { name: "新建文件夹" }).click();
    await page.getByLabel("名称").fill(title);
    await page.getByRole("button", { name: "创建" }).click();
    await expect(page.getByText(title, { exact: true })).toBeVisible();
  }

  await page.getByText(source, { exact: true }).dblclick();
  await expect(
    page.getByRole("navigation", { name: "目录路径" }),
  ).toContainText(source);
  await page
    .locator('#main-content input[type="file"]')
    .first()
    .setInputFiles({
      name: file,
      mimeType: "text/plain",
      buffer: Buffer.from("移动验收内容\n".repeat(20)),
    });
  const row = page.locator("[data-row-index]").filter({ hasText: file });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "移动到…" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: new RegExp(target) })
    .click();
  await page.getByRole("button", { name: "移动到这里" }).click();
  await expect(page.getByText(/已移动 1 项/)).toBeVisible({ timeout: 20_000 });
  await expect(
    page.locator("[data-row-index]").filter({ hasText: file }),
  ).toHaveCount(0);

  await page.goto("/files");
  await page.getByText(target, { exact: true }).dblclick();
  await expect(
    page.locator("[data-row-index]").filter({ hasText: file }),
  ).toBeVisible({ timeout: 15_000 });
});
