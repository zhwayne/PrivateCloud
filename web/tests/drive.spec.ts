import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { login } from "./support";
test("拖放、下载、回收和恢复", async ({ page }) => {
  page.on("pageerror", (e) => console.log(e));
  await login(page);
  await page.getByText("新建文件夹").click();
  await page.getByPlaceholder("未命名文件夹").fill("记录");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await page.locator("[data-node-row]").filter({ hasText: "记录" }).dblclick();
  const data = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["hello"], "sample.txt"));
    transfer.items.add(new File(["world"], "other.txt"));
    return transfer;
  });
  await expect(page.getByText("这里还没有文件")).toBeVisible();
  await page
    .getByRole("region", { name: "文件列表" })
    .dispatchEvent("drop", { dataTransfer: data });
  await expect(page.getByText(/已完成/)).toHaveCount(2);
  await page.getByRole("link", { name: "我的文件" }).click();
  await page.getByPlaceholder("搜索全部文件").fill("sample");
  await expect(
    page.locator("[data-node-row]").filter({ hasText: "sample.txt" }),
  ).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "下载" }).click();
  expect((await readFile(await (await download).path())).toString()).toBe(
    "hello",
  );
  await page.getByRole("checkbox", { name: "选择 sample.txt" }).click();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.getByText("没有匹配的文件")).toBeVisible();
  await page.getByRole("link", { name: "文件回收站" }).click();
  await page.getByRole("checkbox", { name: "选择 sample.txt" }).click();
  await page
    .getByRole("toolbar")
    .getByRole("button", { name: "恢复", exact: true })
    .click();
  await expect(page.getByText("回收站是空的")).toBeVisible();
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
  await page.getByRole("link", { name: /^传输/ }).click();
  await expect(
    page.locator("main").getByText(/需要重新选择文件/),
  ).toBeVisible();
  await page
    .locator("main li input[type=file]")
    .setInputFiles({ ...file, buffer: Buffer.alloc(file.buffer.length, 8) });
  await expect(
    page.locator("main").getByText(/内容与原文件不一致/),
  ).toBeVisible();
  const patch = page.waitForRequest((r) => r.method() === "PATCH");
  await page.locator("main li input[type=file]").setInputFiles(file);
  expect((await patch).headers()["upload-offset"]).toBe("4194304");
  await expect(page.locator("main li").getByText(/已完成/)).toBeVisible();
});
test("目录复制、移动、批量部分失败和安全文本", async ({ page }) => {
  await login(page);
  async function mkdir(name: string) {
    await page.getByRole("button", { name: "新建文件夹" }).click();
    await page.getByPlaceholder("未命名文件夹").fill(name);
    await page.getByRole("button", { name: "创建", exact: true }).click();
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
      .getByRole("dialog")
      .getByRole("button", { name: "目标", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: name + "到「目标」", exact: true })
      .click();
    await expect(page.getByRole("dialog")).not.toBeVisible();
  }
  await page.getByLabel("选择 甲").click();
  await action("复制");
  await page.getByLabel("选择 甲").click();
  await page.getByLabel("选择 乙").click();
  await action("移动");
  await expect(page.getByText(/^甲：目标目录/)).toBeVisible();
  await expect(page.getByLabel("选择 甲")).toBeChecked();
  await expect(page.getByLabel("选择 乙")).toHaveCount(0);
  await page.locator("[data-node-row]").filter({ hasText: "目标" }).dblclick();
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
  await page
    .locator("[data-node-row]")
    .filter({ hasText: "preview.png" })
    .dblclick();
  await expect(
    page.getByRole("dialog").getByAltText("preview.png"),
  ).toBeVisible();
  await page.getByRole("button", { name: "关闭" }).click();
  await page.getByRole("toolbar").getByLabel("取消选择").click();
  // 确保后退目标是受保护的应用页，不能退到新标签页的 about:blank。
  await page.getByRole("link", { name: "最近访问" }).click();
  await expect(page).toHaveURL(/#\/recent/);
  await page.getByRole("link", { name: "我的文件" }).click();
  await expect(page).toHaveURL(/#\/files/);
  await page.screenshot({ path: "test-results/desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "test-results/mobile.png" });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await page.getByLabel("打开导航").click();
  await page.getByLabel("退出登录").click();
  await expect(page.getByPlaceholder("输入密码")).toBeVisible();
  await page.goBack({ waitUntil: "commit" });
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
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const link = (name: string) =>
    page.getByRole("link", { name, exact: true }).click();
  const cell = page.locator("[data-asset]").first();
  await page.getByLabel("选择 cloud.png").click();
  await btn("加入时间轴").click();
  await expect(page.getByText("已加入时间轴", { exact: true })).toBeVisible();
  await link("相册");
  for (const [action, title] of [
    ["新建文件夹", "旅行"],
    ["新建相册", "京都"],
  ]) {
    await btn(action).click();
    await page.getByRole("dialog").getByRole("textbox").fill(title);
    await btn("创建").click();
    await page.getByRole("button", { name: new RegExp(title) }).click();
  }
  await link("时间轴");
  await cell.dblclick();
  await expect(page.getByRole("dialog").locator("img")).toBeVisible();
  await page.getByRole("dialog").getByLabel("收藏", { exact: true }).click();
  await expect(page.getByRole("dialog").getByLabel("取消收藏")).toBeVisible();
  await page.getByRole("dialog").getByText("加入相册").click();
  await page.getByRole("dialog").getByRole("button", { name: /京都/ }).click();
  await expect(page.getByRole("toolbar")).toHaveCount(0);
  const go = async () => {
    await link("相册");
    await page.getByRole("button", { name: /旅行/ }).click();
    await page.getByRole("button", { name: /京都/ }).click();
    await cell.dblclick();
    await btn("显示详情").click();
  };
  await go();
  await page.getByLabel("说明", { exact: true }).fill("京都的清晨");
  await btn("保存说明").click();
  await expect(page.getByText("已更新照片信息", { exact: true })).toBeVisible();
  await btn("关闭").click();
  await cell.getByRole("checkbox").click();
  await btn("设为封面").click();
  await expect(page.getByText("已设置相册封面", { exact: true })).toBeVisible();
  await cell.getByRole("checkbox").click();
  await btn("删除").click();
  await btn("移入照片回收站").click();
  await expect(cell).toHaveCount(0);
  await link("照片回收站");
  await cell.getByRole("checkbox").click();
  await btn("恢复").click();
  await expect(cell).toHaveCount(0);
  await go();
  await expect(page.getByLabel("说明", { exact: true })).toHaveValue(
    "京都的清晨",
  );
  await btn("关闭").click();
  await cell.getByRole("checkbox").click();
  await btn("移出相册").click();
  await expect(cell).toHaveCount(0);
  await link("时间轴");
  await expect(cell).toBeVisible();
});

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
  await page.getByRole("link", { name: "相册" }).click();
  await page.getByRole("button", { name: /设备照片/ }).click();
  await expect(page.getByRole("button", { name: "编辑" })).toHaveCount(0);
  await page.locator("[data-asset]").first().dblclick();
  await expect(page.getByRole("dialog").locator("img")).toBeVisible();
  await page.getByText("播放实况").click();
  const video = page.getByRole("dialog").locator("video");
  await expect(video).toBeVisible();
  await video.evaluate(async (el: HTMLVideoElement) => {
    el.muted = true;
    await el.play();
  });
  // 模拟浏览器解码失败，资源下载仍须可用。
  await video.dispatchEvent("error");
  await expect(page.getByRole("dialog").getByText(/暂无预览/)).toBeVisible();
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
    await page.getByLabel("确认密码").fill(value);
    await confirm.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await page.getByRole("button", { name: "添加用户" }).click();
  await page.getByLabel("用户名", { exact: true }).fill(name);
  await setPassword(old);
  const row = page.locator("main li").filter({ hasText: name });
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
  await expect(user.getByRole("navigation", { name: "路径" })).toBeVisible();
  await user.getByLabel("打开导航").click();
  await expect(user.getByRole("link", { name: "用户管理" })).toHaveCount(0);
  expect((await user.request.get("/api/v1/admin/users")).status()).toBe(403);
  await row.getByRole("button", { name: "重置密码" }).click();
  await setPassword(next);
  await user.reload();
  await loginMember(old);
  await expect(user.getByRole("alert")).toContainText("用户名或密码不正确");
  await loginMember(next);
  await expect(user.getByRole("navigation", { name: "路径" })).toBeVisible();
  await row.getByRole("button", { name: "停用" }).click();
  await page.getByRole("alertdialog").getByRole("button").last().click();
  await expect(row).toContainText("已停用");
  expect((await user.request.get("/api/v1/nodes")).status()).toBe(401);
  await row.getByRole("button", { name: "启用" }).click();
  await page.getByRole("alertdialog").getByRole("button").last().click();
  await expect(row).toContainText("正常");
  await user.reload();
  await loginMember(next);
  await user.getByLabel("打开导航").click();
  await user.getByRole("link", { name: "我的账号" }).click();
  await user.getByRole("button", { name: "修改密码" }).click();
  await user.getByLabel("当前密码").fill(next);
  await user.getByLabel("新密码", { exact: true }).fill(old);
  await user.getByLabel("确认新密码").fill(old);
  await user.getByRole("button", { name: "确认", exact: true }).click();
  await loginMember(old);
  await expect(user.getByRole("navigation", { name: "路径" })).toBeVisible();
  await user.close();
});

test("相册直接上传不创建网盘节点", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: "时间轴" }).click();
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
  await expect(
    page.locator("[data-node-row]").filter({ hasText: "timeline-only.png" }),
  ).toHaveCount(0);
});

test("回收站恢复全部与清空回收站、打包下载", async ({ page }) => {
  await login(page);
  // 浏览器测试共用一个数据目录，数量以服务端统计为准，不假设库里是空的。
  const total = async (query = "") =>
    (await (await page.request.get("/api/v1/photo-selection" + query)).json())
      .count as number;
  const base = await total();
  const data = await page.evaluate(
    () => document.createElement("canvas").toDataURL().split(",")[1],
  );
  await page.getByRole("link", { name: "时间轴" }).click();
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
  // 上传完成后界面停在传输列表，回到时间轴继续操作。
  await page.getByRole("link", { name: "时间轴" }).click();
  await expect(page.locator("[data-asset]").first()).toBeVisible();
  // 打包下载由服务端一次生成 zip，不逐条调用单资源接口。

  await page.getByRole("button", { name: "全选", exact: true }).click();
  await expect(
    page.getByRole("toolbar").getByText(`已选 ${all} 项`),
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

  await page.getByRole("toolbar").getByText("删除", { exact: true }).click();
  await page.getByRole("button", { name: "移入照片回收站" }).click();
  await expect.poll(() => total("?trash=1")).toBe(all);
  await page.getByRole("link", { name: "照片回收站" }).click();
  await expect(page.locator("[data-asset]").first()).toBeVisible();

  await page.getByText("恢复全部", { exact: true }).click();
  await page.getByRole("button", { name: "恢复全部照片" }).click();
  await expect(page.locator("[data-asset]")).toHaveCount(0);
  await expect.poll(() => total("?trash=1")).toBe(0);
  // 「清空回收站」是唯一的不可撤销批量动作，需要单独确认。
  await page.getByRole("link", { name: "时间轴" }).click();

  await page.getByRole("button", { name: "全选", exact: true }).click();

  await page.getByRole("toolbar").getByText("删除", { exact: true }).click();
  await page.getByRole("button", { name: "移入照片回收站" }).click();
  await expect.poll(() => total("?trash=1")).toBe(all);
  await page.getByRole("link", { name: "照片回收站" }).click();

  await page
    .getByRole("button", { name: "清空照片回收站", exact: true })
    .click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "清空照片回收站" })
    .click();
  await expect(page.locator("[data-asset]")).toHaveCount(0);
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
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const link = (name: string) =>
    page.getByRole("link", { name, exact: true }).click();
  const tiles = page.locator("[data-asset]");
  const toolbar = page.getByRole("toolbar");
  const dialog = page.getByRole("dialog");
  const card = (name: string) =>
    page.locator("main li").filter({ hasText: name });
  const enter = async (name: string) =>
    card(name).getByRole("button").first().click();
  const action = async (name: string, op: string) => {
    await card(name).getByLabel("相册操作").click();
    await page.getByRole("menu").getByText(op, { exact: true }).click();
  };
  for (const name of ["archive-a.png", "archive-b.png"]) {
    await page.getByLabel("选择 " + name).click();
    const imported = page.waitForResponse(
      (r) => r.url().endsWith("/import") && r.status() === 200,
    );
    await btn("加入时间轴").click();
    await imported;
    await page.getByLabel("取消选择").click();
  }
  await link("相册");
  for (const title of ["归档", "2026", "精选"]) {
    await btn(title === "精选" ? "新建相册" : "新建文件夹").click();
    await dialog.getByRole("textbox").fill(title);
    await btn("创建").click();
    await enter(title);
  }
  await link("时间轴");
  await btn("存储分析").click();
  await expect(
    dialog.getByRole("button", { name: /云端导入 · 照片/ }),
  ).toBeVisible();
  await btn("关闭").click();
  await page.getByLabel("图库范围").selectOption("duplicates");
  await btn("筛选").click();
  await page.getByPlaceholder("jpg").fill("PNG");
  await btn("应用筛选").click();
  await page.getByLabel("搜索照片").fill("ARCHIVE-A");
  await expect(tiles).toHaveCount(1);
  await page.getByLabel("搜索照片").fill("archive-");
  await expect(tiles).toHaveCount(2);
  await tiles.first().click();
  await expect(dialog).toBeVisible();
  await expect(page.getByLabel("上一张")).toHaveCount(0);
  await page.keyboard.press("ArrowRight");
  await expect(page.getByLabel("上一张")).toBeVisible();
  await expect(page.getByLabel("下一张")).toHaveCount(0);
  await page.keyboard.press("Escape");
  const group = page.getByLabel(/的全部照片/).first();
  await group.click();
  await expect(toolbar).toContainText("已选 2 项");
  await page.getByLabel("取消选择").click();
  await tiles.first().getByRole("checkbox").click();
  await tiles.nth(1).click({ modifiers: ["Shift"] });
  await expect(toolbar).toContainText("已选 2 项");
  await toolbar.getByText("加入相册").click();
  await page.getByLabel("新相册名称").fill("本次选择");
  await btn("新建并加入").click();
  await expect(toolbar).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await (await page.request.get("/api/v1/albums")).json()).items.find(
          (a: any) => a.title === "本次选择",
        )?.asset_count,
    )
    .toBe(2);
  await group.click();
  await btn("调整拍摄时间").click();
  await page.getByLabel("新的拍摄时间").fill("2024-04-02T12:00");
  await btn("统一设置").click();
  await expect(
    page.getByRole("heading", { name: /2024年4月2日/ }),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/library.png" });
  await group.click();
  await toolbar.getByText("隐藏", { exact: true }).click();
  await expect(tiles).toHaveCount(0);
  await btn("撤销").click();
  await expect(tiles).toHaveCount(2);
  await group.click();
  await toolbar.getByText("加入相册").click();
  await dialog.getByRole("button", { name: /精选/ }).click();
  await expect(toolbar).toHaveCount(0);
  async function nested() {
    await link("相册");
    await enter("归档");
    await enter("2026");
    await enter("精选");
  }
  await nested();
  await expect(tiles).toHaveCount(2);
  await expect(page.locator("main header")).toContainText("0 个视频");
  await btn("全选").click();
  await expect(toolbar).toContainText("已选 2 项");
  await tiles.first().getByRole("checkbox").click();
  await expect(toolbar).toContainText("已选 1 项");
  await toolbar.getByText("删除").click();
  await btn("移入照片回收站").click();
  await expect(tiles).toHaveCount(1);
  await link("照片回收站");
  await page.getByLabel("搜索照片").fill("archive-");
  await expect(page).toHaveURL(/trash=1&q=archive-/);
  await expect(tiles).toHaveCount(1);
  await btn("全选").click();
  await btn("恢复").click();
  await expect(tiles).toHaveCount(0);
  await nested();
  await expect(tiles).toHaveCount(2);
  await tiles.first().getByRole("checkbox").click();
  await btn("设为封面").click();
  await expect(page.getByText("已设置相册封面", { exact: true })).toBeVisible();
  const id = new URLSearchParams(page.url().split("?")[1]).get("album");
  const cover = await (await page.request.get("/api/v1/albums/" + id)).json();
  expect(cover.cover).toBeTruthy();
  expect(cover.byte_count).toBeGreaterThan(0);
  await link("相册");
  await enter("归档");
  await action("2026", "删除文件夹");
  await page
    .getByRole("alertdialog")
    .getByText("删除", { exact: true })
    .click();
  await expect(page.getByText(/^请先移走或删除/)).toBeVisible();
  await enter("2026");
  await action("精选", "移动到…");
  await page.getByLabel("目标文件夹").selectOption("");
  await btn("移动").click();
  await expect(card("精选")).toHaveCount(0);
  await btn("返回上级").click();
  await action("2026", "删除文件夹");
  await page
    .getByRole("alertdialog")
    .getByText("删除", { exact: true })
    .click();
  await expect(card("2026")).toHaveCount(0);
  await btn("全部相册").click();
  await enter("精选");
  await expect(tiles).toHaveCount(2);
});

test("相册管理入口、更多按钮和右键操作", async ({ page }) => {
  await login(page);
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await page.getByRole("link", { name: "相册", exact: true }).click();
  await expect(page.getByRole("heading", { name: "相册" })).toBeVisible();
  await btn("新建相册").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("菜单测试");
  await btn("创建").click();
  const card = page.locator("main li").filter({ hasText: "菜单测试" });
  await card.getByLabel("相册操作").click();
  const menu = page.getByRole("menu");
  await expect(menu.getByText("删除相册")).toBeVisible();
  await page.keyboard.press("Escape");
  await card.click({ button: "right" });
  await menu.getByText("重命名").click();
  await dialog.getByRole("textbox").fill("已改名");
  await btn("保存").click();
  await expect(
    page.locator("main li").filter({ hasText: "已改名" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "时间轴" }).click();
  const tile = page.locator("[data-asset]").first();
  await tile.click({ button: "right" });
  await expect(menu.getByText("移到云端回收站")).toBeVisible();
  await menu.getByText("查看详情与下载").click();
  await expect(dialog).toBeVisible();
  for (const [action, view] of [
    ["归档", "archived"],
    ["隐藏（不加密）", "hidden"],
    ["取消隐藏", "archived"],
    ["取消归档", ""],
  ]) {
    const done = page.waitForResponse(
      (r) =>
        r.url().includes("/photo-selection") && r.request().method() === "POST",
    );
    await dialog.getByText(action, { exact: true }).click();
    expect((await done).status()).toBe(200);
    await expect(dialog).toHaveCount(0);
    await page.getByLabel("图库范围").selectOption(view);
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
  await page.route("**/api/v1/photo-selection*", (route) => {
    const sel = JSON.parse(
      new URL(route.request().url()).searchParams.get("sel") || "{}",
    );
    const span = sel.plus?.[0];
    const count = sel.all
      ? 100000 - (sel.minus?.length || 0)
      : Math.abs(
          Number(span.lo.split("!")[1]) - Number(span.hi.split("!")[1]),
        ) + 1;
    return route.fulfill({ json: { snapshot: "fixture", count } });
  });
  await page.getByRole("link", { name: "时间轴" }).click();
  const tiles = page.locator("[data-asset]");
  await page.getByLabel("缩略图大小").click();
  await page.getByText("缩略图 104px").click();
  await page.getByLabel("时间分组").selectOption("month");
  await expect(page.getByRole("heading", { name: "2026年11月" })).toBeVisible();
  await expect(tiles.nth(55)).toBeAttached();
  await tiles.nth(55).getByRole("checkbox").click();
  await tiles.nth(12).click({ modifiers: ["Shift"] });
  const count = page.locator("[data-count]");
  await expect(count).toContainText("已选 44 项");
  await expect(tiles.first().locator("img")).toBeVisible();
  await page.screenshot({ path: "test-results/month.png" });
  await page.getByRole("button", { name: "全选", exact: true }).click();
  await expect(count).toContainText("已选 100000 项");
  await tiles.nth(15).click();
  await expect(count).toContainText("已选 99999 项");
  await page.screenshot({ path: "test-results/select-all.png" });
  const before = pages;
  await page.getByRole("toolbar").getByText("删除").click();
  await page.getByRole("alertdialog").getByText("取消").click();
  await expect(count).toContainText("已选 99999 项");
  // 自动预取页数随视口而变，确认与取消都不应继续加载。
  expect(pages).toBe(before);
  expect(pages).toBeLessThanOrEqual(5);
});
