import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { enter, PNG } from "./support";

/**
 * WCAG A/AA 自动审查只覆盖可机器判定的部分；
 * 手动读屏、焦点顺序和真实操作仍需单独验收。
 */
test("主要页面无 serious/critical 无障碍违规", async ({ page }) => {
  test.setTimeout(120_000);
  await enter(page);

  // 准备有内容的页面，避免只审查空态。
  await page.getByRole("button", { name: "新建文件夹" }).click();
  await page.getByLabel("名称").fill("无障碍目录");
  await page.getByRole("button", { name: "创建" }).click();
  await expect(page.getByText("无障碍目录", { exact: true })).toBeVisible();
  await page.locator('#main-content input[type="file"]').first().setInputFiles({
    name: "无障碍说明.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("合成内容\n".repeat(40)),
  });
  await expect(page.locator("[data-row-index]").filter({hasText:"无障碍说明.txt"})).toBeVisible({
    timeout: 20_000,
  });

  await page.goto("/photos");
  await page.waitForTimeout(700);
  await page.locator('input[accept="image/*,video/*"]').setInputFiles({
    name: "无障碍照片.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await page.waitForTimeout(1500);

  await page.goto("/albums");
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "新建相册" }).first().click();
  await page.getByLabel("相册名称").fill("无障碍相册");
  await page.getByRole("button", { name: "创建" }).click();
  await expect(page.getByText("无障碍相册", { exact: true })).toBeVisible();

  const routes = [
    "/files",
    "/photos",
    "/albums",
    "/trash",
    "/transfers",
    "/recent",
    "/settings/account",
    "/settings/storage",
    "/settings/users",
    "/search?q=无障碍说明",
  ];
  const issues: unknown[] = [];
  for (const route of routes) {
    await page.goto(route);
    await page.waitForTimeout(600);
    const result = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
      .analyze();
    for (const violation of result.violations) {
      if (violation.impact !== "serious" && violation.impact !== "critical") {
        continue;
      }
      issues.push({
        route,
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        targets: violation.nodes.slice(0, 4).map((node) => ({ target: node.target, summary: node.failureSummary, html: node.html.slice(0, 240) })),
      });
    }
  }

  // 搜索照片结果与选择工具条单独审查。
  await page.goto("/search?q=无障碍照片");
  await page.getByRole("tab", { name: /照片/ }).click();
  await page.locator("[data-photo-tile]").first().waitFor({ timeout: 15_000 });
  await page.getByRole("button", { name: "选择", exact: true }).click();
  await page.locator("[data-photo-tile]").first().click();
  await page.waitForTimeout(400);
  const photoSearch = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  for (const violation of photoSearch.violations) {
    if (violation.impact !== "serious" && violation.impact !== "critical") {
      continue;
    }
    issues.push({
      route: "/search (photos selected)",
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.slice(0, 4).map((node) => ({
        target: node.target,
        summary: node.failureSummary,
        html: node.html.slice(0, 240),
      })),
    });
  }

  // 查看器信息面板单独审查（含说明输入框与操作按钮）。
  await page.goto("/photos");
  await page.locator("[data-photo-tile]").first().click();
  await page.getByRole("button", { name: "照片信息" }).click();
  await page.waitForTimeout(500);
  const viewerAudit = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  for (const violation of viewerAudit.violations) {
    if (violation.impact !== "serious" && violation.impact !== "critical") {
      continue;
    }
    issues.push({
      route: "/viewer (info)",
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.slice(0, 4).map((node) => ({
        target: node.target,
        summary: node.failureSummary,
        html: node.html.slice(0, 240),
      })),
    });
  }
  await page.getByRole("button", { name: "关闭预览" }).click();

  // 注销后的登录页单独审查。
  await page.context().clearCookies();
  await page.goto("/login");
  await page.waitForTimeout(600);
  const login = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  for (const violation of login.violations) {
    if (violation.impact !== "serious" && violation.impact !== "critical") {
      continue;
    }
    issues.push({
      route: "/login",
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.slice(0, 4).map((node) => ({ target: node.target, summary: node.failureSummary, html: node.html.slice(0, 240) })),
    });
  }

  expect(issues, JSON.stringify(issues, null, 2)).toEqual([]);
});
