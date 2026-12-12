import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

async function login(page: Page) {
  await page.goto("/");
  await page.getByPlaceholder("输入密码").fill("isolated_browser_fixture");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page.getByRole("heading", { name: "我的文件" })).toBeVisible();
}
test("拖放、下载、回收和恢复", async ({ page }) => {
  page.on("pageerror", (e) => console.log(e));
  await login(page);
  await page.getByText("新建文件夹").click();
  await page.getByPlaceholder("输入名称").fill("记录");
  await page.getByText("确定").click();
  await page.getByRole("button", { name: "记录", exact: true }).click();
  const data = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["hello"], "sample.txt"));
    transfer.items.add(new File(["world"], "other.txt"));
    return transfer;
  });
  await expect(page.getByText("这里还没有文件")).toBeVisible();
  await page.locator("section").dispatchEvent("drop", { dataTransfer: data });
  await expect(page.getByText(/已完成/)).toHaveCount(2);
  await page.getByRole("link", { name: "我的文件" }).click();
  await page.getByPlaceholder("搜索全部文件").fill("sample");
  await expect(page.getByText("sample.txt")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "下载" }).click();
  expect((await readFile(await (await download).path())).toString()).toBe(
    "hello",
  );
  await page.getByLabel("选择 sample.txt").check();
  await page.getByRole("button", { name: "移入回收站" }).click();
  await page.getByText("确定").click();
  await expect(page.getByText("没有匹配的文件")).toBeVisible();
  await page.getByRole("link", { name: "回收站" }).click();
  await page.getByLabel("选择 sample.txt").check();
  await page.getByText("恢复").click();
  await page.getByText("确定").click();
  await expect(page.getByText("回收站为空")).toBeVisible();
  await page.getByRole("button", { name: "退出登录" }).click();
  await expect(page.getByPlaceholder("输入密码")).toBeVisible();
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
});
test("刷新后核对文件内容并续传", async ({ page }) => {
  await login(page);
  const file = {
    name: "resume.bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.alloc(5 * 1024 * 1024, 7),
  };
  await page.route("**/api/v1/uploads/*", (route) =>
    route.request().headers()["upload-offset"] === "4194304"
      ? route.abort()
      : route.continue(),
  );
  await page.locator("input[type=file]").setInputFiles(file);
  await expect(page.getByText(/失败/)).toBeVisible();
  await page.unrouteAll();
  await page.reload();
  await expect(page.getByText(/待重选/)).toBeVisible();
  await page
    .locator("input[type=file]")
    .setInputFiles({ ...file, buffer: Buffer.alloc(file.buffer.length, 8) });
  await expect(page.getByText(/内容不匹配/)).toBeVisible();
  const patch = page.waitForRequest((r) => r.method() === "PATCH");
  await page.locator("input[type=file]").setInputFiles(file);
  expect((await patch).headers()["upload-offset"]).toBe("4194304");
  await expect(page.getByText(/已完成/)).toBeVisible();
});
test("目录复制、移动、批量部分失败和安全文本", async ({ page }) => {
  await login(page);
  async function mkdir(name: string) {
    await page.getByRole("button", { name: "新建文件夹" }).click();
    await page.getByPlaceholder("输入名称").fill(name);
    await page.getByText("确定").click();
    await expect(
      page.getByLabel("选择 " + name, { exact: true }),
    ).toBeVisible();
  }
  await mkdir("目标");
  await mkdir("甲");
  await mkdir("乙");
  const unsafe = "<img src=x onerror=alert(1)>";
  await mkdir(unsafe);
  expect(await page.locator("main img").count()).toBe(0);
  async function action(name: string) {
    await page.getByRole("button", { name, exact: true }).click();
    await page
      .locator("dialog")
      .getByRole("button", { name: "目标", exact: true })
      .click();
    await page.getByText("确定").click();
    await expect(page.locator("dialog")).not.toBeVisible();
  }
  await page.getByLabel("选择 甲").check();
  await action("复制");
  await page.getByLabel("选择 甲").check();
  await page.getByLabel("选择 乙").check();
  await action("移动");
  await expect(page.getByRole("alert")).toContainText("甲");
  await expect(page.getByLabel("选择 甲")).toBeChecked();
  await expect(page.getByLabel("选择 乙")).toHaveCount(0);
  await page.getByRole("button", { name: "目标", exact: true }).click();
  await expect(page.getByLabel("选择 甲")).toBeVisible();
  await expect(page.getByLabel("选择 乙")).toBeVisible();
});
test("预览、退出清理与窄屏", async ({ page }) => {
  await login(page);
  const data = await page.evaluate(
    () => document.createElement("canvas").toDataURL().split(",")[1],
  );
  await page.locator("input[type=file]").setInputFiles({
    name: "preview.png",
    mimeType: "image/png",
    buffer: Buffer.from(data, "base64"),
  });
  await expect(page.getByText(/已完成/)).toBeVisible();
  await page.getByRole("link", { name: "我的文件" }).click();
  await page.getByText("preview.png").click();
  await expect(page.getByAltText("图片预览")).toBeVisible();
  await page.getByLabel("关闭").click();
  await page.getByLabel("取消选择").click();
  await page.screenshot({ path: "test-results/desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "test-results/mobile.png" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await page.getByLabel("退出登录").click();
  await page.goBack();
  await expect(page.getByPlaceholder("输入密码")).toBeVisible();
  await expect(page.getByText("preview.png")).toHaveCount(0);
});
