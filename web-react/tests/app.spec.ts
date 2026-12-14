import { expect, test } from "@playwright/test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { enter, photoCount, PNG } from "./support";

test("命令面板：快捷键、键盘导航、设置跳转与全局搜索", async ({ page }) => {
  await enter(page);
  await expect(page.getByRole("button", { name: "搜索文件、照片与相册 ⌘K" })).toBeVisible();
  await page.getByRole("button",{name:"收起侧栏"}).click();
  await page.getByRole("button",{name:"展开侧栏"}).click();
  await page.getByRole("button",{name:"搜索文件、照片与相册 ⌘K"}).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toBeHidden();
  const commandFolderName = `命令选择-${Date.now().toString(36)}`;
  await page.getByRole("button", { name: "新建文件夹" }).click();
  await page.getByLabel("名称").fill(commandFolderName);
  await page.getByRole("button", { name: "创建" }).click();
  await expect(page.getByRole("button", { name: /命令选择-.*文件夹/ })).toBeVisible();

  await page.keyboard.press("Meta+k");
  const input = page.getByRole("textbox", { name: "搜索文件、照片、相册和命令" });
  await expect(input).toBeFocused();
  await expect(page.getByRole("option", { name: /全选已加载文件/ })).toBeVisible();
  await input.press("Enter");
  await expect(page.getByText(/已选 \d+ 项/)).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("option", { name: /清除文件选择/ })).toBeVisible();
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(page.getByText(/已选 \d+ 项/)).toHaveCount(0);
  await page.keyboard.press("Control+k");
  await expect(input).toBeFocused();
  await input.fill(commandFolderName);
  await expect(page.getByRole("option", { name: new RegExp(`打开目录：${commandFolderName}`) })).toBeVisible();
  await input.press("Enter");
  await expect(page).toHaveURL(/\/files\/[0-9a-f-]+$/);
  await expect(page.getByText(commandFolderName, { exact: true })).toBeVisible();

  await page.keyboard.press("Control+k");
  await expect(input).toBeFocused();
  await expect(page.getByText(/(快速跳转|最近使用)/, { exact: false })).toBeVisible();
  await input.fill("外观");
  await expect(page.getByRole("option", { name: /外观设置/ })).toBeVisible();
  await input.press("Enter");
  await expect(page).toHaveURL(/\/settings\/appearance$/);
  await expect(page.getByRole("heading", { name: "外观" })).toBeVisible();

  await page.keyboard.press("Control+k");
  await input.fill("测试照片");
  await input.press("Enter");
  await expect(page).toHaveURL(/\/search\?q=%E6%B5%8B%E8%AF%95%E7%85%A7%E7%89%87$/);
  await expect(page.getByRole("textbox", { name: "搜索文件、照片与相册" })).toHaveValue("测试照片");

  await page.keyboard.press("Control+k");
  await input.fill("旅行");
  await input.press("ArrowDown");
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(page).toHaveURL(/\/search\?q=%E6%97%85%E8%A1%8C&type=albums$/);
  await expect(page.getByRole("tab", { name: "相册" })).toHaveAttribute("aria-selected", "true");

  await page.keyboard.press("Control+k");
  await input.fill("照片时间轴");
  await input.press("Enter");
  await expect(page).toHaveURL(/\/photos$/);
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("option", { name: /进入照片选择模式/ })).toBeVisible();
  await input.press("Enter");
  await expect(page.getByRole("button", { name: "取消选择" })).toBeVisible();
});

test("文件：新建、重命名、移入回收站", async ({ page }) => {
  await enter(page);
  const suffix = Date.now().toString(36);
  const name = `回归目录-${suffix}`;
  const renamed = `${name}-改名`;

  await page.getByRole("button", { name: "新建文件夹" }).click();
  await page.getByLabel("名称").fill(name);
  await page.getByRole("button", { name: "创建" }).click();
  await expect(page.getByText(name, { exact: true })).toBeVisible();

  await page.getByText(name, { exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "重命名" }).click();
  const field = page.getByLabel("新名称");
  await field.fill(renamed);
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.getByText(renamed, { exact: true })).toBeVisible();

  await page.getByText(renamed, { exact: true }).click();
  await page.getByRole("button", { name: /删除$/ }).click();
  await page.getByRole("button", { name: "移到回收站" }).click();
  await expect(page.getByText(renamed, { exact: true })).toHaveCount(0);
});

test("拖拽整理与框选", async ({ page }) => {
  await enter(page);
  const suffix = Date.now().toString(36);
  const source = `拖拽源-${suffix}`;
  const target = `拖拽目标-${suffix}`;
  for (const name of [source, target]) {
    await page.getByRole("button", { name: "新建文件夹" }).click();
    await page.getByLabel("名称").fill(name);
    await page.getByRole("button", { name: "创建" }).click();
    await expect(page.getByText(name, { exact: true })).toBeVisible();
  }

  await page.getByText(source, { exact: true }).dragTo(
    page.getByText(target, { exact: true }),
  );
  await expect(page.getByText(source, { exact: true })).toHaveCount(0);

  await page.getByText(target, { exact: true }).dblclick();
  await expect(page.getByText(source, { exact: true })).toBeVisible();

  // 在空白处拖出选框，命中当前目录内容。
  await page.mouse.move(900, 620);
  await page.mouse.down();
  await page.mouse.move(300, 120, { steps: 10 });
  await page.mouse.up();
  await expect(page.getByText(/已选 1 项/)).toBeVisible();
  await page.keyboard.press("Escape");
});

test("照片：上传后进入选择模式并显示数量", async ({ page }) => {
  await enter(page);
  await page.goto("/photos");
  await page.waitForTimeout(800);
  const before = await photoCount(page);

  await page.locator('input[accept="image/*,video/*"]').setInputFiles({
    name: `回归照片-${Date.now().toString(36)}.png`,
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect
    .poll(() => photoCount(page), { timeout: 30_000 })
    .toBe(before + 1);
  await page.reload();
  await page.waitForTimeout(800);

  await page.getByRole("button", { name: "选择", exact: true }).click();
  await page.locator('[data-photo-tile]').first().click();
  await expect(page.getByText("已选 1 项")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText(/已选 1 项/)).toHaveCount(0);
});

test("照片网格方向键移动焦点并可用空格选择", async ({ page }) => {
  await enter(page);
  await page.goto("/photos");
  await page.waitForTimeout(800);
  const beforeKeyboardUpload = await photoCount(page);
  for (let index = 0; index < 2; index++) {
    await page.locator('input[accept="image/*,video/*"]').setInputFiles({
      name: `键盘照片-${Date.now().toString(36)}-${index}.png`,
      mimeType: "image/png",
      buffer: PNG,
    });
  }
  // 虚拟化只挂载可视区域，数量以服务端为准；随后刷新，让新照片参与焦点测试。
  await expect
    .poll(() => photoCount(page), { timeout: 30_000 })
    .toBe(beforeKeyboardUpload+2);
  await page.reload();
  await page.waitForTimeout(800);
  const tiles = page.locator('[data-photo-tile]');
  await tiles.first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(tiles.nth(1)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByText("已选 1 项")).toBeVisible();
  await page.keyboard.press("Escape");
});

test("照片选择遇到 412 显示范围变化提示", async ({ page }) => {
  await enter(page);
  await page.goto("/photos");
  const before = await photoCount(page);
  await page.locator('input[accept="image/*,video/*"]').setInputFiles({
    name: `冲突照片-${Date.now().toString(36)}.png`,
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect
    .poll(() => photoCount(page), { timeout: 30_000 })
    .toBe(before + 1);
  await page.reload();
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "选择", exact: true }).click();
  await page.locator("[data-photo-tile]").first().click();
  await page.route("**/api/v1/photo-selection?**", async (route) => {
    if (route.request().method() === "POST") {
      await route.fulfill({
        status: 412,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "precondition_failed", message: "版本冲突" },
        }),
      });
    } else {
      await route.continue();
    }
  });
  await page.getByRole("button", { name: "收藏", exact: true }).click();
  await expect(
    page.getByText("照片范围已变化，请重新确认后操作"),
  ).toBeVisible({ timeout: 15_000 });
  await page.unroute("**/api/v1/photo-selection?**");
});

test("下载任务写入流并在面板显示完成", async ({ page }) => {
  await page.addInitScript(() => {
    const state = { bytes: 0, closed: false, aborted: false };
    (window as unknown as { __pcDownload: typeof state }).__pcDownload = state;
    Object.defineProperty(window, "showSaveFilePicker", {
      configurable: true,
      value: async () => ({
        createWritable: async () => ({
          write: async (chunk: { byteLength: number }) => {
            state.bytes += chunk.byteLength;
          },
          close: async () => {
            state.closed = true;
          },
          abort: async () => {
            state.aborted = true;
          },
        }),
      }),
    });
  });
  await enter(page);
  const name = `下载测试-${Date.now().toString(36)}.txt`;
  await page
    .locator('#main-content input[type="file"]')
    .first()
    .setInputFiles({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from("下载任务验收内容\n".repeat(80)),
    });
  const row = page.locator("[data-row-index]").filter({ hasText: name });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(page.getByText("已选 1 项")).toBeVisible();
  await page.getByRole("button", { name: /下载$/ }).first().click();
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            (window as unknown as { __pcDownload: { closed: boolean } })
              .__pcDownload.closed,
        ),
      { timeout: 20_000 },
    )
    .toBe(true);
  const bytes = await page.evaluate(
    () =>
      (window as unknown as { __pcDownload: { bytes: number } }).__pcDownload
        .bytes,
  );
  expect(bytes).toBeGreaterThan(0);
  await expect(page.getByText("已完成").first()).toBeVisible();
});

test("文件夹上传保留目录层级", async ({ page }) => {
  await enter(page);
  const root = mkdtempSync(path.join(tmpdir(), "pc-upload-"));
  const base = path.join(root, `上传目录-${Date.now().toString(36)}`);
  mkdirSync(path.join(base, "子目录"), { recursive: true });
  writeFileSync(path.join(base, "说明.txt"), "根目录文件\n".repeat(20));
  writeFileSync(path.join(base, "子目录", "明细.txt"), "子目录文件\n".repeat(20));

  await page.locator('input[webkitdirectory]').setInputFiles(base);
  const folder = page.getByText(path.basename(base), { exact: true });
  await expect(folder).toBeVisible({ timeout: 30_000 });
  await folder.dblclick();
  await expect(page.getByText("说明.txt", { exact: true })).toBeVisible();
  await page.getByText("子目录", { exact: true }).dblclick();
  await expect(page.getByText("明细.txt", { exact: true })).toBeVisible();
});

test("读取失败显示错误与重试而不是空库", async ({ page }) => {
  await enter(page);
  await page.route("**/api/v1/assets?**", (route) => route.abort());
  await page.goto("/photos");
  await expect(
    page.getByText("网络中断，请检查连接后重试"),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "重试" })).toBeVisible();
  await page.unroute("**/api/v1/assets?**");
  await page.getByRole("button", { name: "重试" }).click();
  await expect(page.getByText("网络中断，请检查连接后重试")).toHaveCount(0, {
    timeout: 20_000,
  });
});

test("文件列表方向键移动焦点与选择", async ({ page }) => {
  await enter(page);
  await page.goto("/files");
  const rows = page.locator('[data-row-index]');
  await expect(rows.first()).toBeVisible();
  await rows.first().click();
  await page.keyboard.press("ArrowDown");
  await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ArrowUp");
  await expect(rows.first()).toHaveAttribute("aria-pressed", "true");
});

test("会话失效回到登录页", async ({ page }) => {
  await enter(page);
  await page.route("**/api/v1/nodes?**", (route) =>
    route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "unauthorized", message: "登录已失效" },
      }),
    }),
  );
  await page.goto("/files");
  await page.waitForURL("**/login", { timeout: 15_000 });
  await expect(page.getByRole("button", { name: "登录" })).toBeVisible();
  await page.unroute("**/api/v1/nodes?**");
});

test("页面标题与跳到主要内容", async ({ page }) => {
  await enter(page);
  await expect(page).toHaveTitle("文件 · PrivateCloud");
  await page.goto("/photos");
  await expect(page).toHaveTitle("照片 · PrivateCloud");
  await page.goto("/settings/storage");
  await expect(page).toHaveTitle("设置 · PrivateCloud");

  await page.goto("/files");
  await page.waitForTimeout(400);
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "跳到主要内容" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();
  await expect(page).toHaveURL(/#main-content$/);
});

test("未知路径显示 404 并可返回文件", async ({ page }) => {
  await enter(page);
  await page.goto("/unknown-route");
  await expect(page.getByText("页面不存在", { exact: true })).toBeVisible();
  await expect(page).toHaveTitle("页面不存在 · PrivateCloud");
  await page.getByRole("button", { name: "返回文件" }).click();
  await expect(page).toHaveURL(/\/files$/);
});

test("登录页标题", async ({ page }) => {
  await page.context().clearCookies();
  await page.goto("/login");
  await expect(page).toHaveTitle("登录 · PrivateCloud");
  await expect(page.getByRole("button", { name: "登录" })).toBeVisible();
});

test("照片说明保存并在重新打开后保留", async ({ page }) => {
  await enter(page);
  await page.goto("/photos");
  const before = await photoCount(page);
  await page.locator('input[accept="image/*,video/*"]').setInputFiles({
    name: `说明照片-${Date.now().toString(36)}.png`,
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect
    .poll(() => photoCount(page), { timeout: 30_000 })
    .toBe(before + 1);
  await page.reload();
  await page.waitForTimeout(800);

  await page.locator("[data-photo-tile]").first().click();
  await page.getByRole("button", { name: "照片信息" }).click();
  const caption = page.getByLabel("照片说明");
  await caption.fill("这是一段验收说明");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("说明已保存")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "关闭预览" }).click();

  await page.locator("[data-photo-tile]").first().click();
  await page.getByRole("button", { name: "照片信息" }).click();
  await expect(page.getByLabel("照片说明")).toHaveValue("这是一段验收说明");
  await page.getByRole("button", { name: "关闭预览" }).click();
});

test("断网提示与恢复", async ({ page, context }) => {
  await enter(page);
  await context.setOffline(true);
  await expect(page.getByText(/网络已断开/)).toBeVisible({ timeout: 10_000 });
  await context.setOffline(false);
  await expect(page.getByText(/网络已断开/)).toHaveCount(0, {
    timeout: 10_000,
  });
});

test("全局搜索与深浅色切换", async ({ page }) => {
  await enter(page);
  await page.keyboard.press("Meta+k");
  const commandInput = page.getByRole("textbox", { name: "搜索文件、照片、相册和命令" });
  await expect(commandInput).toBeFocused();
  await commandInput.fill("设计");
  await commandInput.press("Enter");
  const input = page.getByRole("textbox", { name: "搜索文件、照片与相册" });
  await expect(page).toHaveURL(/\/search\?q=/);
  await expect(input).toHaveValue("设计");

  await page.getByTestId("account-menu").click();
  await page.getByRole("menuitem", { name: "深色" }).click();
  await expect(page.locator("body")).toHaveAttribute("theme-mode", "dark");
  await page.getByTestId("account-menu").click();
  await page.getByRole("menuitem", { name: "浅色" }).click();
  await expect(page.locator("body")).toHaveAttribute("theme-mode", "light");
});
