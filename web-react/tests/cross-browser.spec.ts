import { expect, test } from "@playwright/test";
import { enter, PNG } from "./support";

/** WebKit/Firefox 只验证核心浏览、上传、预览、主题与搜索，不覆盖 Chromium 专有下载能力。 */
test("核心浏览、预览、主题与搜索在非 Chromium 引擎可用", async ({ page }) => {
  await enter(page);
  const suffix = Date.now().toString(36);
  const name = `跨浏览器-${suffix}.txt`;

  await page.goto("/files");
  await page
    .locator('#main-content input[type="file"]')
    .first()
    .setInputFiles({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from("跨浏览器预览内容\n".repeat(30)),
    });
  const row = page.locator("[data-row-index]").filter({ hasText: name });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.dblclick();
  await expect(page.getByRole("dialog")).toBeVisible({ timeout: 15_000 });
  // WebKit 没有文件流写入能力，应回退原生下载并明确提示没有进度面板。
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "下载", exact: true })
    .click();
  await expect(page.getByText(/无法在传输面板显示进度/)).toBeVisible();
  await page.keyboard.press("Escape");

  await page.goto("/photos");
  await page.locator('input[accept="image/*,video/*"]').setInputFiles({
    name: `跨浏览器-${suffix}.png`,
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect(page.locator("[data-photo-tile]").first()).toBeVisible({
    timeout: 30_000,
  });

  await page.getByTestId("account-menu").click();
  await page.getByRole("menuitem", { name: "深色" }).click();
  await expect(page.locator("body")).toHaveAttribute("theme-mode", "dark");
  await expect(page.getByRole("menuitem", { name: "深色" })).toHaveCount(0);

  await page.goto("/search");
  await page.getByRole("textbox", { name: "搜索文件、照片与相册" }).fill(name);
  await expect(page.getByText(name, { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await page.screenshot({
    path: `test-results/cross-browser-${browserName(page)}.png`,
  });
});

function browserName(page: {
  context: () => {
    browser: () => { browserType: () => { name: () => string } } | null;
  };
}) {
  return page.context().browser()?.browserType().name() ?? "unknown";
}
