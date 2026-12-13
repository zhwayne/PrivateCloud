import { expect, test } from "@playwright/test";
import { enter } from "./support";

test("管理员创建用户并停用账号", async ({ page }) => {
  test.setTimeout(60_000);
  await enter(page);
  const username = `回归用户-${Date.now().toString(36)}`;
  await page.goto("/settings/users");

  await page.getByPlaceholder("用户名").fill(username);
  await page
    .getByPlaceholder("初始密码（至少 12 位）")
    .fill("isolated-user-password");
  await page.getByRole("button", { name: "添加", exact: true }).click();
  await expect(page.getByText("用户已创建")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(username, { exact: false })).toBeVisible();

  await page.getByRole("switch", { name: "停用账号" }).click();
  await expect(page.getByText("账号已停用")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("已停用").first()).toBeVisible();
});
