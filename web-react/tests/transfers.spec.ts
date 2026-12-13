import { expect, test } from "@playwright/test";
import { enter } from "./support";

test("传输队列全部暂停、继续与取消", async ({ page, context }) => {
  test.setTimeout(90_000);
  await enter(page);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 30,
    downloadThroughput: -1,
    uploadThroughput: 128 * 1024,
  });

  const name = `队列测试-${Date.now().toString(36)}.bin`;
  await page.locator('input[type="file"]').first().setInputFiles({
    name,
    mimeType: "application/octet-stream",
    buffer: Buffer.alloc(8 * 1024 * 1024, 5),
  });
  await page.getByRole("link", { name: "传输" }).click();
  const main = page.getByRole("main");
  const menu = main.getByRole("button", { name: "传输队列操作" });

  await expect(menu).toBeVisible();
  await menu.click();
  await page.getByRole("menuitem", { name: "全部暂停" }).click();
  await expect(main.getByText("已暂停").first()).toBeVisible({
    timeout: 15_000,
  });

  await menu.click();
  await page.getByRole("menuitem", { name: "全部继续" }).click();
  await expect(main.getByText(/上传中|计算中/).first()).toBeVisible({
    timeout: 15_000,
  });

  await menu.click();
  await page.getByRole("menuitem", { name: "全部取消…" }).click();
  await page.getByRole("button", { name: "全部取消" }).click();
  // 隔离根可能恢复出前序测试遗留的缺失会话，这里只断言本任务被取消。
  await expect(main.getByText(name)).toHaveCount(0, { timeout: 20_000 });

  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
});
