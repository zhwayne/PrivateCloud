import { expect, type Page } from "@playwright/test";

// 浏览器测试实例是隔离数据目录：首次运行需要设置管理员密码，之后用同一密码登录。
export async function login(page: Page) {
  await page.goto("/");
  const username = page.getByPlaceholder("输入用户名");
  await expect(username).toBeVisible();
  if ((await username.getAttribute("readonly")) !== null) {
    await page
      .getByPlaceholder("至少 12 个字符")
      .fill("isolated_browser_fixture");
    await page
      .getByPlaceholder("再次输入密码")
      .fill("isolated_browser_fixture");
    await page.getByRole("button", { name: "设置并登录" }).click();
  } else {
    await username.fill("admin");
    await page.getByPlaceholder("输入密码").fill("isolated_browser_fixture");
    await page.getByRole("button", { name: "登录", exact: true }).click();
  }
  await expect(page.getByRole("heading", { name: "我的文件" })).toBeVisible();
}
