import { expect, test } from "@playwright/test";
import { enter } from "./support";

test("传输队列全部暂停、继续与取消", async ({ page }) => {
  test.setTimeout(90_000);
  await enter(page);
  const name = `队列测试-${Date.now().toString(36)}.bin`;

  // 用请求闸门固定住首个分块，避免依赖网络限速的时序。
  let releaseUpload!: () => void;
  const uploadGate = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  await page.route("**/api/v1/uploads/**", async (route) => {
    if (route.request().method() === "PATCH") await uploadGate;
    await route.continue().catch(() => {});
  });

  await page
    .locator('#main-content input[type="file"]')
    .first()
    .setInputFiles({
      name,
      mimeType: "application/octet-stream",
      buffer: Buffer.alloc(8 * 1024 * 1024, 5),
    });
  await expect(
    page.getByRole("region", { name: "传输任务" }).getByText(name),
  ).toBeVisible();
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
  releaseUpload();
  await page.unroute("**/api/v1/uploads/**");
});
