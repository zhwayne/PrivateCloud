import { expect, test } from "@playwright/test";
import { enter } from "./support";

test("390 与 1024 宽度无横向溢出", async ({ page }) => {
  test.setTimeout(120_000);
  await enter(page);
  const routes = [
    "/files",
    "/photos",
    "/albums",
    "/trash",
    "/transfers",
    "/search",
    "/recent",
    "/settings/account",
    "/settings/storage",
    "/settings/users",
  ];

  for (const width of [390, 1024]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    for (const route of routes) {
      await page.goto(route);
      await page.waitForTimeout(450);
      const metrics = await page.evaluate(() => ({
        client: document.documentElement.clientWidth,
        scroll: document.documentElement.scrollWidth,
      }));
      expect(
        metrics.scroll,
        `${route} 在 ${width}px 横向溢出：${metrics.scroll} > ${metrics.client}`,
      ).toBeLessThanOrEqual(metrics.client + 1);
    }
  }
});
