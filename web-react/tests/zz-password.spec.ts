import { expect, test, type Page } from "@playwright/test";
import { PASSWORD, enter } from "./support";

const NEXT = "isolated-next-password";

async function login(page: Page, password: string) {
  await page.getByLabel("密码", { exact: true }).fill(password);
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForURL("**/files", { timeout: 20_000 });
}

test("修改密码后要求重新登录并可改回", async ({ page }) => {
  test.setTimeout(90_000);
  await enter(page);
  await page.goto("/settings/account");
  await page.getByLabel("当前密码", { exact: true }).fill(PASSWORD);
  await page.getByLabel("新密码", { exact: true }).fill(NEXT);
  await page.getByLabel("确认新密码", { exact: true }).fill(NEXT);
  await page.getByRole("button", { name: "更新密码" }).click();
  await page.waitForURL("**/login", { timeout: 20_000 });
  await login(page, NEXT);

  await page.goto("/settings/account");
  await page.getByLabel("当前密码", { exact: true }).fill(NEXT);
  await page.getByLabel("新密码", { exact: true }).fill(PASSWORD);
  await page.getByLabel("确认新密码", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "更新密码" }).click();
  await page.waitForURL("**/login", { timeout: 20_000 });
  await login(page, PASSWORD);
  await expect(page).toHaveURL(/\/files$/);
});
