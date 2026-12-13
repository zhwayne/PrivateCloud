import { expect, test } from "@playwright/test";
import { enter } from "./support";

test("相册重命名与删除", async ({ page }) => {
  test.setTimeout(60_000);
  await enter(page);
  const suffix = Date.now().toString(36);
  const name = `管理相册-${suffix}`;
  const renamed = `管理相册-改名-${suffix}`;

  await page.goto("/albums");
  await page.getByRole("button", { name: "新建相册" }).first().click();
  await page.getByLabel("相册名称").fill(name);
  await page.getByRole("button", { name: "创建" }).click();
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await page.getByText(name, { exact: true }).click();

  await page.getByRole("button", { name: "相册操作" }).click();
  await page.getByRole("menuitem", { name: "重命名" }).click();
  await page.getByLabel("名称").fill(renamed);
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.getByRole("heading", { name: renamed })).toBeVisible({
    timeout: 15_000,
  });

  await page.getByRole("button", { name: "相册操作" }).click();
  await page.getByRole("menuitem", { name: "删除相册" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "删除相册" }).click();
  await expect(page).toHaveURL(/\/albums$/);
  await expect(page.getByText(renamed, { exact: true })).toHaveCount(0);
});
