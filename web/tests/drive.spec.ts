import { existsSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { login } from "./support";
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
  await page.getByRole("button", { name: "关闭" }).click();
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

test("网盘导入、嵌套相册、收藏和移出", async ({ page }) => {
  await login(page);
  const data = await page.evaluate(
    () => document.createElement("canvas").toDataURL().split(",")[1],
  );
  await page.locator("input[type=file]").setInputFiles({
    name: "cloud.png",
    mimeType: "image/png",
    buffer: Buffer.from(data, "base64"),
  });
  await expect(page.getByText(/已完成/)).toBeVisible();
  await page.getByRole("link", { name: "我的文件" }).click();
  await page.getByLabel("选择 cloud.png").check();
  await page.getByText("加入时间轴").click();
  await expect(page.getByLabel("查看资产")).toBeVisible();
  for (const [type, name] of [
    ["新建相册", "出发前"],
    ["新建相册文件夹", "旅行"],
    ["新建相册", "京都"],
  ]) {
    await page.getByRole("button", { name: type, exact: true }).click();
    await page.getByPlaceholder("名称").fill(name);
    await page.getByRole("button", { name: "保存" }).click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    if (name === "出发前")
      await page.getByText("时间轴", { exact: true }).click();
  }
  await page.getByText("时间轴", { exact: true }).click();
  await expect(
    page.locator(".albums button").filter({ hasText: /出发前|旅行/ }),
  ).toHaveText([/出发前/, /旅行/]);
  await page.getByLabel("查看资产").first().click();
  await expect(page.locator("dialog img")).toBeVisible();
  await page.getByLabel("收藏", { exact: true }).click();
  await expect(page.getByLabel("取消收藏")).toBeVisible();
  await page.getByLabel("目标相册").selectOption({ label: "旅行 / 京都" });
  await page.getByText("加入相册").click();
  await expect(page.getByText("移出相册")).toBeVisible();
  await page.getByRole("button", { name: "关闭" }).click();
  await page.getByRole("button", { name: /旅行/ }).click();
  await page.getByRole("button", { name: /京都/ }).click();
  await page.getByLabel("查看资产").click();
  await page.getByPlaceholder("照片说明").fill("京都的清晨");
  await page.getByText("保存说明").click();
  await page.getByRole("button", { name: "关闭" }).click();
  await page.getByText("批量选择").click();
  const tile = page.getByLabel("查看资产");
  await tile.click();
  await page.getByText("设为封面").click();
  await expect(page.getByText("已选 0 项")).toBeVisible();
  await tile.click();
  page.once("dialog", (d) => d.accept());
  await page.getByText("移到回收站", { exact: true }).click();
  await expect(tile).toHaveCount(0);
  await page.getByText("相册回收站", { exact: true }).click();
  await tile.click();
  await page.getByRole("button", { name: "恢复", exact: true }).click();
  await expect(tile).toHaveCount(0);
  await page.getByText("时间轴", { exact: true }).click();
  await page.getByRole("button", { name: /旅行/ }).click();
  await page.getByRole("button", { name: /京都/ }).click();
  await tile.click();
  await expect(page.getByPlaceholder("照片说明")).toHaveValue("京都的清晨");
  await page.getByText("移出相册").click();
  await page.getByRole("button", { name: "关闭" }).click();
  await expect(page.getByText(/在时间轴打开照片/)).toBeVisible();
});

import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
test("设备批次发布 Live Photo 后网页可播放并下载，来源不可编辑", async ({
  page,
  request,
}) => {
  await login(page);
  const api = "/api/v1";
  const loginRes = await request.post(api + "/device-sessions", {
    data: {
      username: "admin",
      label: "模拟设备",
      password: "isolated_browser_fixture",
    },
  });
  const token = (await loginRes.json()).access_token;
  const auth = { Authorization: "Bearer " + token };
  const post = async (path: string, data: unknown) => {
    const res = await request.post(api + path, {
      headers: { ...auth, "Idempotency-Key": randomUUID() },
      data,
    });
    expect(res.ok()).toBeTruthy();
    return res.json();
  };
  const png = await page.evaluate(
    () => document.createElement("canvas").toDataURL().split(",")[1],
  );
  const movie = execFileSync(
    process.env.PC_FFMPEG ||
      (existsSync("../server-go/.tools/ffmpeg")
        ? "../server-go/.tools/ffmpeg"
        : "ffmpeg"),
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=blue:s=160x90:d=1",
      "-c:v",
      "libx264",
      "-movflags",
      "frag_keyframe+empty_moov",
      "-f",
      "mp4",
      "pipe:1",
    ],
  );
  const bytes: Record<string, Buffer> = {
    photo: Buffer.from(png, "base64"),
    pairedVideo: movie,
  };
  const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
  const resources = Object.entries(bytes).map(([role, buf]) => ({
    key: role,
    role,
    name: role,
    media_type: role === "photo" ? "image/png" : "video/mp4",
    size: buf.length,
    sha256: hash(buf),
  }));
  const batch = await post("/backup-batches", {
    batch_id: "live",
    epoch: "e",
    base_sequence: 0,
    access: "full",
    assets_enumerated: true,
    enumerated: true,
    final_page: true,
    unread: 0,
    failures: 0,
    assets: [{ local_id: "L", kind: "live", resources, version: 1 }],
    collections: [{ local_id: "A", kind: "album", title: "设备照片" }],
    members: [{ album: "A", asset: "L" }],
  });
  const path = "/backup-batches/" + batch.id;
  for (const slot of batch.slots) {
    const row = await post(path + "/slots/" + slot.id, {});
    const buf = bytes[slot.resource_key];
    const url = "/uploads/" + row.id;
    const patch = await request.patch(api + url, {
      headers: {
        ...auth,
        "Content-Type": "application/octet-stream",
        "Upload-Offset": "0",
        "Upload-Checksum": hash(buf),
      },
      data: buf,
    });
    expect(patch.status()).toBe(204);
    await post(url + "/complete", {});
  }
  await post(path + "/complete", {});
  await page.getByRole("link", { name: "云端相册" }).click();
  await page.getByRole("button", { name: /设备照片/ }).click();
  await expect(page.getByRole("button", { name: "编辑" })).toHaveCount(0);
  await page.getByLabel("查看资产").click();
  await expect(page.locator("dialog img")).toBeVisible();
  await page.getByText("播放 Live Photo").click();
  const video = page.locator("dialog video");
  await expect(video).toBeVisible();
  await video.evaluate(async (el: HTMLVideoElement) => {
    el.muted = true;
    await el.play();
  });
  // 模拟浏览器解码失败，资源下载仍须可用。
  await video.dispatchEvent("error");
  await expect(page.locator("dialog").getByText("暂无预览")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: /pairedVideo/ }).click();
  expect(hash(await readFile(await (await download).path()))).toBe(hash(movie));
});

test("管理员分配账号、重置密码和停用，普通用户不能管理其他账号", async ({
  page,
  browser,
  baseURL,
}) => {
  await login(page);
  await page.getByRole("link", { name: "用户管理" }).click();
  const name = "成员-" + randomUUID().slice(0, 6);
  const old = "isolated_member_password",
    next = "isolated_reset_password";
  const confirm = page.getByRole("button", { name: "确认", exact: true });
  async function setPassword(value: string) {
    await page.getByPlaceholder("至少 12 个字符").fill(value);
    await page.getByPlaceholder("再次输入密码").fill(value);
    await confirm.click();
    await expect(page.locator("dialog[open]")).toHaveCount(0);
  }
  await page.getByRole("button", { name: "添加用户" }).click();
  await page.getByPlaceholder("输入用户名").fill(name);
  await setPassword(old);
  const row = page.locator(".person").filter({ hasText: name });
  await expect(row).toBeVisible();
  const user = await browser.newPage({
    baseURL,
    viewport: { width: 390, height: 844 },
  });
  await user.goto("/");
  await expect(user.getByText("注册")).toHaveCount(0);
  async function loginMember(p: string) {
    await user.getByPlaceholder("输入用户名").fill(name);
    await user.getByPlaceholder("输入密码").fill(p);
    await user.getByRole("button", { name: "登录", exact: true }).click();
  }
  await loginMember(old);
  await expect(user.getByRole("heading", { name: "我的文件" })).toBeVisible();
  await expect(user.getByRole("link", { name: "用户管理" })).toHaveCount(0);
  expect((await user.request.get("/api/v1/admin/users")).status()).toBe(403);
  await row.getByRole("button", { name: "重置密码" }).click();
  await setPassword(next);
  await user.reload();
  await loginMember(old);
  await expect(user.getByRole("alert")).toContainText("用户名或密码不正确");
  await loginMember(next);
  await expect(user.getByRole("heading", { name: "我的文件" })).toBeVisible();
  await row.getByRole("button", { name: "停用" }).click();
  await confirm.click();
  await expect(row).toContainText("已停用");
  expect((await user.request.get("/api/v1/nodes")).status()).toBe(401);
  await row.getByRole("button", { name: "启用" }).click();
  await confirm.click();
  await expect(row).toContainText("正常");
  await user.reload();
  await loginMember(next);
  await user.getByRole("link", { name: "我的账号" }).click();
  await user.getByRole("button", { name: "修改密码" }).click();
  await user.getByLabel("当前密码").fill(next);
  await user.getByPlaceholder("至少 12 个字符").fill(old);
  await user.getByPlaceholder("再次输入密码").fill(old);
  await user.getByRole("button", { name: "确认", exact: true }).click();
  await loginMember(old);
  await expect(user.getByRole("heading", { name: "我的文件" })).toBeVisible();
  await user.close();
});

test("相册直接上传不创建网盘节点", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: "云端相册" }).click();
  const png = await page.evaluate(
    () => document.createElement("canvas").toDataURL().split(",")[1],
  );
  const done = page.waitForResponse(
    (r) => r.url().endsWith("/complete") && r.request().method() === "POST",
  );
  await page.locator('input[accept="image/*,video/*"]').setInputFiles({
    name: "timeline-only.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  const result = await (await done).json();
  expect(result.asset_id).toBeTruthy();
  expect(result.node_id).toBeUndefined();
  const row = await (
    await page.request.get("/api/v1/assets/" + result.asset_id)
  ).json();
  expect(row.resources[0].name).toBe("timeline-only.png");
  await page.getByRole("link", { name: "我的文件" }).click();
  await expect(page.getByText("timeline-only.png")).toHaveCount(0);
});

test("回收站恢复全部与清空回收站、打包下载", async ({ page }) => {
  await login(page);
  // 浏览器测试共用一个数据目录，数量以服务端统计为准，不假设库里是空的。
  const total = async (query = "") =>
    (
      await (
        await page.request.get("/api/v1/photo-selection" + query)
      ).json()
    ).count as number;
  const base = await total();
  const data = await page.evaluate(
    () => document.createElement("canvas").toDataURL().split(",")[1],
  );
  await page.getByRole("link", { name: "云端相册" }).click();
  const upload = page.waitForResponse(
    (r) => r.url().endsWith("/complete") && r.request().method() === "POST",
  );
  await page.locator('input[accept="image/*,video/*"]').setInputFiles(
    ["batch-a.png", "batch-b.png"].map((name) => ({
      name,
      mimeType: "image/png",
      buffer: Buffer.from(data, "base64"),
    })),
  );
  await upload;
  const all = base + 2;
  await expect.poll(() => total()).toBe(all);
  // 上传完成后界面停在传输列表，回到云端相册继续操作。
  await page.getByRole("link", { name: "云端相册" }).click();
  await expect(page.getByLabel("查看资产").first()).toBeVisible();
  // 打包下载由服务端一次生成 zip，不逐条调用单资源接口。
  await page.getByText("批量选择").click();
  await page.getByText("全选所有匹配项").click();
  await expect(
    page.getByText(new RegExp(`已选 ${all} 项（跨全部页面`)),
  ).toBeVisible();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByText("下载", { exact: true }).click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/\.zip$/);
  const saved = await file.path();
  expect(saved).not.toBeNull();
  const head = await readFile(saved!);
  expect(head.subarray(0, 2).toString()).toBe("PK");
  expect(head.byteLength).toBeGreaterThan(200);
  // 回收站提供独立的「恢复全部」，一次恢复整批而不需要逐项操作。
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByText("移到回收站", { exact: true }).click();
  await expect.poll(() => total("?trash=1")).toBe(all);
  await page.getByText("相册回收站", { exact: true }).click();
  await expect(page.getByLabel("查看资产").first()).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByText("恢复全部", { exact: true }).click();
  await expect(page.getByText(`已恢复 ${all} 项`)).toBeVisible();
  await expect(page.getByLabel("查看资产")).toHaveCount(0);
  await expect.poll(() => total("?trash=1")).toBe(0);
  // 「清空回收站」是唯一的不可撤销批量动作，需要单独确认。
  await page.getByText("时间轴", { exact: true }).click();
  await page.getByText("批量选择").click();
  await page.getByText("全选所有匹配项").click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByText("移到回收站", { exact: true }).click();
  await expect.poll(() => total("?trash=1")).toBe(all);
  await page.getByText("相册回收站", { exact: true }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByText("清空回收站", { exact: true }).click();
  await expect(page.getByText(`已清空回收站 ${all} 项`)).toBeVisible();
  await expect(page.getByLabel("查看资产")).toHaveCount(0);
  // 本次全选覆盖整个隔离图库，清空后库里没有残留资产，回收站也为空。
  await expect.poll(() => total()).toBe(0);
  await expect.poll(() => total("?trash=1")).toBe(0);
});

test("相册文件夹嵌套、批量加入、封面和删除保留照片", async ({ page }) => {
  await login(page);
  const data = await page.evaluate(
    () => document.createElement("canvas").toDataURL().split(",")[1],
  );
  await page.locator("input[type=file]").setInputFiles(
    ["archive-a.png", "archive-b.png"].map((name) => ({
      name,
      mimeType: "image/png",
      buffer: Buffer.from(data, "base64"),
    })),
  );
  await expect(page.getByText(/已完成/)).toHaveCount(2);
  await page.getByRole("link", { name: "我的文件" }).click();
  // 网盘单次只能导入一项，导入后自动跳到时间轴。
  for (const name of ["archive-a.png", "archive-b.png"]) {
    await page.getByLabel("选择 " + name).check();
    await page.getByText("加入时间轴").click();
    await expect(page.getByRole("heading", { name: "云端相册" })).toBeVisible();
    await page.getByRole("link", { name: "我的文件" }).click();
  }
  await page.getByRole("link", { name: "云端相册" }).click();
  // 建立 归档 / 2026 两级文件夹，并在其中创建相册。
  await page
    .getByRole("button", { name: "新建相册文件夹", exact: true })
    .click();
  await page.getByPlaceholder("名称").fill("归档");
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await page
    .getByRole("button", { name: "新建相册文件夹", exact: true })
    .click();
  await page.getByPlaceholder("名称").fill("2026");
  await page.getByLabel("位置").selectOption({ label: "归档" });
  await page.getByRole("button", { name: "保存" }).click();
  await page.getByRole("button", { name: "新建相册", exact: true }).click();
  await page.getByPlaceholder("名称").fill("精选");
  await page.getByRole("button", { name: "保存" }).click();
  // 从时间轴批量加入两张照片。
  await page.getByText("时间轴", { exact: true }).click();
  await page.getByText("批量选择").click();
  const tiles = page.getByLabel("查看资产");
  await page.getByText("存储分析", { exact: true }).click();
  await expect(
    page.getByRole("button", { name: /云端导入 · 照片/ }),
  ).toBeVisible();
  await page.getByText("更多筛选").click();
  await page.getByLabel("当前资源完全重复").check();
  await page.getByPlaceholder("例如 HEIC").fill("PNG");
  await page.getByPlaceholder("文件名或说明").fill("ARCHIVE-A");
  await page.getByRole("button", { name: "筛选", exact: true }).click();
  await expect(tiles).toHaveCount(1);
  await page.getByPlaceholder("文件名或说明").fill("archive-");
  await page.getByRole("button", { name: "筛选", exact: true }).click();
  await expect(tiles).toHaveCount(2);
  await page.getByText("取消选择", { exact: true }).click();
  await tiles.first().click();
  await expect(page.getByLabel("上一张")).toBeDisabled();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByLabel("下一张")).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByText("批量选择").click();
  await page.getByLabel(/的全部照片/).first().click();
  await expect(page.getByText("已选 2 项")).toBeVisible();
  await page.getByText("取消选择", { exact: true }).click();
  // 单击勾选控件建立锚点，Shift 单击另一张即可跨页选中两点之间的全部照片。
  await tiles.nth(0).hover();
  await page.locator(".grid-photos .pick").nth(0).click();
  await tiles.nth(1).click({ modifiers: ["Shift"] });
  await expect(page.getByText("已选 2 项")).toBeVisible();
  // 「更多整理」是浮层菜单：先展开，再点其中的操作，不影响工具栏高度。
  const more = async (name: string) => {
    await page.getByText("更多整理").click();
    await page.locator(".more-menu").getByText(name).click();
  };
  page.once("dialog", (d) => d.accept("批量新建"));
  await more("用所选项目新建相册");
  await expect(
    page.locator(".album-card").filter({ hasText: "批量新建" }),
  ).toContainText("2 项");
  await page.getByLabel(/的全部照片/).first().click();
  await page.screenshot({ path: "test-results/library.png", fullPage: true });
  await more("调整拍摄时间");
  await page.getByLabel("新的拍摄时间").fill("2024-04-02T12:00");
  page.once("dialog", (d) => d.accept());
  await page.getByText("统一设置").click();
  await expect(
    page.getByRole("heading", { name: /2024年4月2日/ }),
  ).toBeVisible();
  await page.getByLabel(/的全部照片/).first().click();
  await more("隐藏（不加密）");
  await expect(tiles).toHaveCount(0);
  await page.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(tiles).toHaveCount(2);
  await page.getByLabel(/的全部照片/).first().click();
  await page
    .getByLabel("批量目标")
    .selectOption({ label: "归档 / 2026 / 精选" });
  await page.getByText("批量加入").click();
  await expect(page.getByText("已选 0 项")).toBeVisible();
  await page.getByRole("button", { name: /^归档 云端/ }).click();
  await page.getByRole("button", { name: /2026/ }).click();
  await page.getByRole("button", { name: /精选/ }).click();
  await expect(page.getByLabel("查看资产")).toHaveCount(2);
  await expect(page.getByText(/2 项 · 0 个视频/)).toBeVisible();
  await page.getByText("全选所有匹配项").click();
  await expect(page.getByText(/已选 2 项（跨全部页面/)).toBeVisible();
  await tiles.first().click();
  await expect(page.getByText(/已选 1 项（跨全部页面/)).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await page.getByText("移到回收站", { exact: true }).click();
  await expect(tiles).toHaveCount(1);
  await page.getByText("相册回收站", { exact: true }).click();
  await page.getByPlaceholder("文件名或说明").fill("archive-");
  await page.getByRole("button", { name: "筛选", exact: true }).click();
  await expect(tiles).toHaveCount(1);
  await page.getByText("全选所有匹配项").click();
  await page.getByText("恢复", { exact: true }).click({ trial: true });
  // 恢复不弹确认框，批量操作直接执行；这里不留对话框处理器，避免影响后续断言。
  await page.getByText("恢复", { exact: true }).click();
  await expect(tiles).toHaveCount(0);
  await page.getByText("时间轴", { exact: true }).click();
  await page.getByRole("button", { name: /^归档 云端/ }).click();
  await page.getByRole("button", { name: /2026/ }).click();
  await page.getByRole("button", { name: /精选/ }).click();
  await expect(tiles).toHaveCount(2);
  // 批量选择模式下单击照片即选中，工具栏据此给出单项操作。
  await page.getByText("批量选择").click();
  await tiles.first().click();
  await page.getByText("设为封面", { exact: true }).click();
  const albums = await (
    await page.request.get("/api/v1/albums?q=" + encodeURIComponent("精选"))
  ).json();
  const cover = await (
    await page.request.get("/api/v1/albums/" + albums.items[0].id)
  ).json();
  expect(cover.cover).toBeTruthy();
  expect(cover.byte_count).toBeGreaterThan(0);
  // 非空文件夹给出明确处置说明，不会隐式删除相册或照片。
  await page.getByRole("button", { name: "← 返回" }).click();
  await expect(
    page.locator("strong").filter({ hasText: "归档 / 2026" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("请先移走或删除");
  // 移出相册到顶层后，空文件夹可以删除，照片仍在时间轴。
  await page.getByRole("button", { name: /精选/ }).click();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByLabel("位置").selectOption({ label: "顶层" });
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await page.getByText("时间轴", { exact: true }).click();
  await page.getByRole("button", { name: /^归档 云端/ }).click();
  await page.getByRole("button", { name: /2026/ }).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.getByRole("button", { name: /2026/ })).toHaveCount(0);
  await page.getByText("时间轴", { exact: true }).click();
  await page.getByRole("button", { name: /精选/ }).click();
  await expect(page.getByLabel("查看资产")).toHaveCount(2);
});

test("相册管理入口、更多按钮和右键操作", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: "云端相册" }).click();
  await page.getByRole("button", { name: "相册管理" }).click();
  await expect(page.getByRole("heading", { name: "相册管理" })).toBeVisible();
  await page.getByRole("button", { name: "新建相册", exact: true }).click();
  await page.getByPlaceholder("名称").fill("菜单测试");
  await page.getByRole("button", { name: "保存" }).click();
  await page.getByRole("button", { name: "相册管理" }).click();
  const card = page.locator(".album-card").filter({ hasText: "菜单测试" });
  await card.getByLabel("更多操作").click();
  const menu = page.locator(".photo-menu");
  await expect(menu.getByText("删除相册")).toBeVisible();
  await page.keyboard.press("Escape");
  await card.click({ button: "right" });
  await menu.getByText("重命名、移动或排序").click();
  await page.getByPlaceholder("名称").fill("已改名");
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await page.getByText("时间轴", { exact: true }).click();
  await expect(
    page.locator(".album-card").filter({ hasText: "已改名" }),
  ).toBeVisible();
  const tile = page.getByLabel("查看资产").first();
  await tile.click({ button: "right" });
  await expect(menu.getByText("移到云端回收站")).toBeVisible();
  await menu.getByText("查看详情与下载").click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  for (const [action, view] of [
    ["归档（保留相册）", "已归档"],
    ["隐藏（不加密）", "已隐藏"],
    ["取消隐藏", "已归档"],
    ["取消归档", "时间轴"],
  ]) {
    await dialog.getByText(action, { exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole("button", { name: view, exact: true }).click();
    await tile.click();
    await expect(dialog).toBeVisible();
  }
});

test("十万项分页夹具按月浏览、跨页连选和网格密度", async ({ page }) => {
  await login(page);
  // 只动态生成请求页，避免浏览器测试夹具自身持有整库数据。
  let pages = 0;
  await page.route(/\/api\/v1\/assets(\?|$)/, (route) => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get("cursor") || 0);
    const end = Math.min(offset + 50, 100000);
    const items = Array.from({ length: end - offset }, (_, i) => {
      const taken = new Date(
        Date.UTC(2026, 10, 30, 0, -(offset + i) * 60),
      ).toISOString();
      return {
        id: String(offset + i + 1),
        kind: "photo",
        version: 1,
        revision: 1,
        metadata: {},
        taken,
        order_key: taken,
      };
    });
    pages++;
    return route.fulfill({
      json: { items, next_cursor: end < 100000 ? String(end) : null },
    });
  });
  await page.route(/\/api\/v1\/assets\/\d+\/preview/, (route) => {
    const n = Number(route.request().url().split("/").at(-2));
    return route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><defs><linearGradient id="g" x2=".8" y2="1"><stop stop-color="hsl(${(n * 37) % 360},55%,80%)"/><stop offset="1" stop-color="hsl(${(n * 37 + 50) % 360},45%,40%)"/></linearGradient></defs><rect width="200" height="200" fill="url(#g)"/></svg>`,
    });
  });
  await page.getByRole("link", { name: "云端相册" }).click();
  const tiles = page.getByLabel("查看资产");
  await expect(tiles).toHaveCount(50);
  await page.getByLabel("网格密度").selectOption("96");
  await page.getByLabel("时间分组").selectOption("month");
  await expect(page.getByRole("heading", { name: "2026年11月" })).toBeVisible();
  await page.getByText("加载更多", { exact: true }).click();
  await expect(tiles).toHaveCount(100);
  await page.getByText("批量选择").click();
  await tiles.nth(55).click();
  await tiles.nth(12).click({ modifiers: ["Shift"] });
  await expect(page.getByText("已选 44 项")).toBeVisible();
  await expect(tiles.first().locator("img")).toBeVisible();
  await page.screenshot({ path: "test-results/month.png" });
  // 统计接口按选择描述返回数量，客户端不遍历分页也能得到准确总数。
  await page.route("**/api/v1/photo-selection*", (route) => {
    const sel = JSON.parse(
      new URL(route.request().url()).searchParams.get("sel") || "{}",
    );
    const count = sel.all ? 100000 - (sel.minus?.length || 0) : 0;
    return route.fulfill({ json: { snapshot: "fixture", count } });
  });
  await page.getByText("全选所有匹配项").click();
  await expect(page.getByText(/已选 100000 项/)).toBeVisible();
  await tiles.nth(15).click();
  await expect(page.getByText(/已选 99999 项/)).toBeVisible();
  await page.screenshot({ path: "test-results/select-all.png" });
  page.once("dialog", (d) => d.dismiss());
  await page.getByText("移到回收站", { exact: true }).click();
  await expect(page.getByText(/已选 99999 项/)).toBeVisible();
  expect(pages).toBe(2);
});
