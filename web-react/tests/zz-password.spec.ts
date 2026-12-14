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
  await page.getByRole("button", { name: "修改密码" }).click();
  const current = page.getByLabel("当前密码", { exact: true });
  await current.fill("invalid-password");
  await page.getByLabel("新密码", { exact: true }).fill("short");
  await page.getByLabel("确认新密码", { exact: true }).fill("short");
  await page.getByRole("button", { name: "更新密码" }).click();
  await expect(page.getByText("新密码需要 12–256 个字符")).toBeVisible();
  await page.getByLabel("新密码", { exact: true }).fill(NEXT);
  await page.getByLabel("确认新密码", { exact: true }).fill(NEXT);
  const rejected = page.waitForResponse("**/account/password");
  await page.getByRole("button", { name: "更新密码" }).click();
  expect((await rejected).ok()).toBe(false);
  await page.getByRole("dialog").getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.getByRole("button", { name: "修改密码" }).click();
  await expect(current).toHaveValue("");
  await current.fill(PASSWORD);
  await page.getByLabel("新密码", { exact: true }).fill(NEXT);
  await page.getByLabel("确认新密码", { exact: true }).fill(NEXT);
  await page.getByRole("button", { name: "更新密码" }).click();
  await page.waitForURL("**/login", { timeout: 20_000 });
  await login(page, NEXT);

  await page.goto("/settings/account");
  await page.getByRole("button", { name: "修改密码" }).click();
  await page.getByLabel("当前密码", { exact: true }).fill(NEXT);
  await page.getByLabel("新密码", { exact: true }).fill(PASSWORD);
  await page.getByLabel("确认新密码", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "更新密码" }).click();
  await page.waitForURL("**/login", { timeout: 20_000 });
  await login(page, PASSWORD);
  await expect(page).toHaveURL(/\/files$/);
});
