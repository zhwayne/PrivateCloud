import type { Page } from "@playwright/test";

export const PASSWORD = "isolated-test-password";

export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

export async function photoCount(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const selection = encodeURIComponent(JSON.stringify({ all: true }));
    const response = await fetch(
      "/api/v1/photo-selection?precise=1&sel=" + selection,
    );
    return (await response.json()).count as number;
  });
}

/** 隔离根首次进入时创建管理员，之后按测试密码登录。 */
export async function enter(page: Page) {
  await page.goto("/");
  await page.waitForTimeout(500);
  if (page.url().includes("/setup")) {
    await page.getByLabel("密码", { exact: true }).fill(PASSWORD);
    await page.getByLabel("确认密码").fill(PASSWORD);
    await page.getByRole("button", { name: "创建管理员" }).click();
    await page.waitForURL("**/login");
  }
  if (page.url().includes("/login")) {
    await page.getByLabel("密码", { exact: true }).fill(PASSWORD);
    await page.getByRole("button", { name: "登录" }).click();
  }
  await page.waitForURL("**/files", { timeout: 20_000 });
}
