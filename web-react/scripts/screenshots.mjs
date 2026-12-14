/**
 * 隔离验收脚本：在临时根上走完设置管理员、登录、上传与选择流程，并保存截图。
 * 不允许指向日常实例；默认连接 web-react 的 browser-test 服务端与 Vite 开发代理。
 */
import { chromium } from "@playwright/test";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const BASE = process.env.PC_WEB ?? "http://127.0.0.1:5173";
const OUT = resolve(process.env.PC_SHOTS ?? "../docs/quality-review/web-react");
const PASSWORD = "isolated-test-password";

mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 1,
  locale: "zh-CN",
  timezoneId: "Asia/Shanghai",
});
const page = await context.newPage();
const errors = [];
// 用内存写入器代替原生保存对话框，截图流程可以展示真实下载任务进度。
await page.addInitScript(() => {
  const state = { bytes: 0, closed: false };
  window.__pcDownload = state;
  Object.defineProperty(window, "showSaveFilePicker", {
    configurable: true,
    value: async () => ({
      createWritable: async () => ({
        write: async (chunk) => {
          state.bytes += chunk.byteLength;
        },
        close: async () => {
          state.closed = true;
        },
        abort: async () => {},
      }),
    }),
  });
});
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});
page.on("pageerror", (error) => errors.push(String(error)));

let csrf = "";

async function api(method, path, body, extraHeaders = {}) {
  const headers = {
    "X-CSRF-Token": csrf,
    ...(method === "GET" ? {} : { "Idempotency-Key": crypto.randomUUID() }),
    ...extraHeaders,
  };
  let payload;
  if (body instanceof Uint8Array) {
    payload = Buffer.from(body);
    headers["Content-Type"] = "application/octet-stream";
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }
  const response = await context.request.fetch(BASE + path, {
    method,
    headers,
    data: payload,
  });
  if (!response.ok()) {
    throw new Error(
      `${method} ${path} -> ${response.status()} ${await response.text()}`,
    );
  }
  const text = await response.text();
  return text ? JSON.parse(text) : {};
}

async function refreshCsrf() {
  const session = await api("GET", "/api/v1/sessions/current");
  csrf = session.csrf_token;
  return session;
}

async function uploadFile(parentId, name, bytes) {
  const sha = createHash("sha256").update(bytes).digest("hex");
  const session = await api("POST", "/api/v1/uploads", {
    parent_id: parentId,
    name,
    size: bytes.length,
    sha256: sha,
  });
  await api(
    "PATCH",
    `/api/v1/uploads/${session.id}`,
    bytes,
    {
      "Upload-Offset": "0",
      "Upload-Checksum": sha,
    },
  );
  await api("POST", `/api/v1/uploads/${session.id}/complete`, { sha256: sha });
}

async function uploadPhoto(name, bytes) {
  const sha = createHash("sha256").update(bytes).digest("hex");
  const session = await api("POST", "/api/v1/asset-uploads", {
    name,
    size: bytes.length,
    kind: "photo",
    sha256: sha,
  });
  await api("PATCH", `/api/v1/uploads/${session.id}`, bytes, {
    "Upload-Offset": "0",
    "Upload-Checksum": sha,
  });
  await api("POST", `/api/v1/uploads/${session.id}/complete`, { sha256: sha });
}

async function makeJpeg(title, from, to) {
  const canvas = await context.newPage();
  await canvas.setViewportSize({ width: 1200, height: 900 });
  await canvas.setContent(
    `<html><body style="margin:0"><div style="width:1200px;height:900px;display:flex;align-items:flex-end;padding:64px;box-sizing:border-box;background:linear-gradient(135deg,${from},${to});font-family:-apple-system,'PingFang SC',sans-serif;color:rgba(255,255,255,.92);font-size:56px;letter-spacing:-.02em">${title}</div></body></html>`,
  );
  const shot = await canvas.screenshot({ type: "jpeg", quality: 86 });
  await canvas.close();
  return new Uint8Array(shot);
}

async function shot(name) {
  await page.waitForTimeout(350);
  await page.screenshot({ path: resolve(OUT, name), fullPage: false });
  console.log("shot", name);
}

async function waitForPhotoPreview() {
  await page.waitForFunction(
    () => [...document.querySelectorAll("[data-photo-tile] img")].some((image) => image.complete && image.naturalWidth > 0),
    undefined,
    { timeout: 12000 },
  ).catch(() => {});
}

try {
  await page.goto(BASE + "/");
  await page.waitForTimeout(600);

  if (page.url().includes("/setup")) {
    await shot("01-setup.png");
    await page.getByLabel("密码", { exact: true }).fill(PASSWORD);
    await page.getByLabel("确认密码").fill(PASSWORD);
    await page.getByRole("button", { name: "创建管理员" }).click();
    await page.waitForURL("**/login", { timeout: 15000 });
  }

  await page.waitForTimeout(400);
  await shot("02-login.png");
  await page.getByLabel("密码", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForURL("**/files", { timeout: 15000 });
  await refreshCsrf();

  // 清理上一轮遗留的未完成上传会话，避免恢复出来的失败任务干扰截图。
  const staleUploads = await api("GET", "/api/v1/uploads");
  for (const upload of staleUploads.items) {
    await api("DELETE", `/api/v1/uploads/${upload.id}`).catch(() => {});
  }
  await page.reload();
  await page.waitForTimeout(500);
  await refreshCsrf();

  // 只使用合成内容：文字说明文件与渐变色块，不包含任何个人照片。
  const root = await api("GET", "/api/v1/nodes");
  const rootId = root.root_id;
  const existing = new Set(root.items.map((item) => item.name));
  const folders = ["工作资料", "家庭相册", "项目文档", "收件箱"];
  for (const name of folders) {
    if (existing.has(name)) continue;
    await api("POST", "/api/v1/nodes", { parent_id: rootId, name });
  }
  const listAfter = await api("GET", `/api/v1/nodes?parent_id=${rootId}`);
  const folderId = Object.fromEntries(
    listAfter.items.map((item) => [item.name, item.id]),
  );

  const folderNames = async (id) => {
    const listing = await api("GET", `/api/v1/nodes?parent_id=${id}&limit=200`);
    return new Set(listing.items.map((item) => item.name));
  };
  const ensureFile = async (parentId, name, build) => {
    const names = await folderNames(parentId);
    if (names.has(name)) return;
    await uploadFile(parentId, name, build());
  };

  await ensureFile(rootId, "设计说明.md", () =>
    new TextEncoder().encode(
      "# PrivateCloud 设计说明\n\n这是隔离验收使用的合成文本文件。\n".repeat(12),
    ),
  );
  await ensureFile(rootId, "季度计划.txt", () =>
    new TextEncoder().encode("合成测试内容，用于验证列表与排序。\n".repeat(30)),
  );
  await ensureFile(rootId, "归档数据.csv", () =>
    new TextEncoder().encode("name,size\nphoto,1200\nvideo,8400\n".repeat(40)),
  );
  const pdfPage = await context.newPage();
  await pdfPage.setContent(
    `<html><body style="font-family:-apple-system,'PingFang SC';padding:56px;color:#1c1e24"><h1 style="font-size:30px">PrivateCloud 产品说明</h1><p style="line-height:1.8">这是隔离验收使用的合成 PDF 文档。</p><p style="margin-top:220px;color:#6b7280">第 1 页 · 合成内容</p></body></html>`,
  );
  const pdfBuffer = await pdfPage.pdf({ format: "A4", printBackground: true });
  await pdfPage.close();
  await ensureFile(rootId, "产品说明.pdf", () => new Uint8Array(pdfBuffer));

  const initialAssets = await api("GET", "/api/v1/assets?limit=100");
  if (initialAssets.items.length === 0) {
    const covers = [
      ["海岸清晨", "#1d4ed8", "#0ea5e9", "封面.jpg"],
      ["山谷薄雾", "#065f46", "#84cc16", "远行.jpg"],
      ["城市夜色", "#4c1d95", "#db2777", "夜景.jpg"],
      ["林间小路", "#92400e", "#f59e0b", "林间.jpg"],
      ["湖边日落", "#7c2d12", "#f97316", "日落.jpg"],
      ["雨后街道", "#0f172a", "#38bdf8", "雨后.jpg"],
      ["旧城午后", "#78350f", "#fbbf24", "旧城.jpg"],
      ["远山云海", "#134e4a", "#5eead4", "远山.jpg"],
      ["海面晨光", "#1e3a8a", "#93c5fd", "晨光.jpg"],
      ["窗边静物", "#3f3f46", "#a1a1aa", "静物.jpg"],
      ["秋日树林", "#713f12", "#facc15", "秋日.jpg"],
      ["冬夜街角", "#1e1b4b", "#818cf8", "冬夜.jpg"],
    ];
    for (const [title, from, to, name] of covers) {
      await uploadPhoto(name, await makeJpeg(title, from, to));
    }
  }

  await ensureFile(folderId["工作资料"], "需求整理.md", () =>
    new TextEncoder().encode("## 需求整理\n\n- 文件浏览\n- 照片时间轴\n".repeat(10)),
  );
  await ensureFile(folderId["项目文档"], "接口清单.txt", () =>
    new TextEncoder().encode("GET /nodes\nGET /assets\n".repeat(20)),
  );

  // 给合成照片分配不同拍摄时间，让时间轴出现真实的日期分组。
  const dates = [
    "2026-12-13T09:24:00+08:00",
    "2026-12-13T16:05:00+08:00",
    "2026-11-28T11:40:00+08:00",
    "2026-10-02T18:10:00+08:00",
    "2026-08-19T07:35:00+08:00",
    "2025-12-31T23:50:00+08:00",
  ];
  const assetPage = await api("GET", "/api/v1/assets?limit=50");
  for (let index = 0; index < assetPage.items.length; index++) {
    const asset = assetPage.items[index];
    const taken = dates[index % dates.length];
    if (asset.taken === taken) continue;
    await api("POST", "/api/v1/photo-actions", {
      action: "set_taken",
      items: [{ id: asset.id, revision: asset.revision }],
      taken,
    });
  }

  // 合成相册：一个根相册带封面，一个嵌套文件夹中的相册，一个空相册。
  const albumsNow = await api("GET", "/api/v1/albums");
  const cloudAlbum = (title) =>
    albumsNow.items.find(
      (item) => item.title === title && item.source.startsWith("cloud:"),
    );
  const foldersNow = await api("GET", "/api/v1/album-folders");
  let travelFolder = foldersNow.items.find(
    (item) => item.title === "旅行" && item.source.startsWith("cloud:"),
  );
  if (!travelFolder) {
    travelFolder = await api("POST", "/api/v1/album-folders", {
      title: "旅行",
      parent: null,
    });
  }
  const photos = (await api("GET", "/api/v1/assets?limit=12")).items;

  let coast = cloudAlbum("海岸旅行");
  if (!coast) {
    coast = await api("POST", "/api/v1/albums", { title: "海岸旅行", parent: null });
    await api("POST", "/api/v1/photo-actions", {
      action: "add",
      album: coast.id,
      revision: coast.revision,
      items: photos.slice(0, 5).map((asset) => ({
        id: asset.id,
        revision: asset.revision,
      })),
    });
  }
  const coastDetail = await api("GET", `/api/v1/albums/${coast.id}`);
  if (!coastDetail.cover) {
    await api("POST", "/api/v1/photo-actions", {
      action: "cover",
      album: coast.id,
      revision: coastDetail.revision,
      items: photos.slice(0, 1).map((asset) => ({
        id: asset.id,
        revision: asset.revision,
      })),
    });
  }

  let city = cloudAlbum("城市夜色");
  if (!city) {
    city = await api("POST", "/api/v1/albums", {
      title: "城市夜色",
      parent: travelFolder.id,
    });
    await api("POST", "/api/v1/photo-actions", {
      action: "add",
      album: city.id,
      revision: city.revision,
      items: photos.slice(5, 8).map((asset) => ({
        id: asset.id,
        revision: asset.revision,
      })),
    });
  }
  if (!cloudAlbum("家庭")) {
    await api("POST", "/api/v1/albums", { title: "家庭", parent: null });
  }

  await page.reload();
  await page.waitForSelector("text=设计说明.md", { timeout: 15000 });
  await shot("03-files-list.png");

  await page.keyboard.press("Meta+k");
  await page.getByRole("textbox", { name: "搜索文件、照片、相册和命令" }).waitFor();
  await shot("39-command-palette.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("45-command-palette-mobile.png");
  await page.setViewportSize({ width: 1024, height: 768 });
  await shot("46-command-palette-tablet.png");
  await page.setViewportSize({ width: 1440, height: 900 });
  const commandInput = page.getByRole("textbox", { name: "搜索文件、照片、相册和命令" });
  await commandInput.fill("外观");
  await shot("40-command-search.png");
  await commandInput.fill("收件箱");
  await page.getByRole("option", { name: /打开目录：收件箱/ }).waitFor({ timeout: 15000 });
  await shot("47-command-folder-search.png");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+k");
  await page.getByRole("textbox", { name: "搜索文件、照片、相册和命令" }).waitFor();
  await commandInput.fill("外观");
  await commandInput.press("ArrowDown");
  await commandInput.press("ArrowUp");
  await commandInput.press("Enter");
  await page.waitForURL("**/settings/appearance");
  await page.waitForTimeout(300);
  await shot("41-settings-appearance-command.png");
  await page.goto(BASE + "/files");
  await page.waitForSelector("text=设计说明.md", { timeout: 15000 });

  await page.getByLabel("网格视图").click();
  await page.waitForTimeout(500);
  await shot("04-files-grid.png");

  await page.getByLabel("列表视图").click();
  await page.waitForTimeout(300);
  await page.locator("text=设计说明.md").click();
  await page.keyboard.down("Meta");
  await page.locator("text=季度计划.txt").click();
  await page.keyboard.up("Meta");
  await shot("05-files-selected.png");
  await page.keyboard.press("Escape");

  await page.getByText("工作资料").first().dblclick();
  await page.waitForTimeout(600);
  await shot("06-folder.png");

  await page.goto(BASE + "/photos");
  await page.waitForTimeout(900);
  await waitForPhotoPreview();
  await shot("09-photos.png");

  await page.locator('[data-photo-tile]').first().click();
  await page.waitForTimeout(700);
  await shot("10-viewer.png");
  await page.keyboard.press("i");
  await page.waitForTimeout(600);
  await shot("11-viewer-info.png");
  await page.getByLabel("关闭预览").click();
  await page.waitForTimeout(500);

  await page.getByRole("button", { name: "选择", exact: true }).click();
  await page.locator('[data-photo-tile]').nth(0).click();
  await page.locator('[data-photo-tile]').nth(1).click();
  await page.waitForTimeout(500);
  await shot("12-photos-selected.png");
  await page.keyboard.press("Escape");

  await page.goto(BASE + "/albums");
  await page.waitForTimeout(900);
  await shot("15-albums.png");
  await page.getByText("海岸旅行").first().click();
  await page.waitForTimeout(900);
  await shot("16-album-detail.png");
  await page.getByRole("button", { name: "选择", exact: true }).click();
  await page.locator('[data-photo-tile]').first().click();
  await page.getByRole("button", { name: "更多操作" }).click();
  await page.getByRole("menuitem", { name: "移动到相册…" }).click();
  await page.waitForTimeout(500);
  await shot("33-album-move.png");
  await page.keyboard.press("Escape");

  // 限速上传，截取传输面板与任务页的真实进度。
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 60,
    downloadThroughput: -1,
    uploadThroughput: 1024 * 1024,
  });
  await page.goto(BASE + "/files");
  await page.waitForTimeout(700);
  await page.locator('input[type="file"]').first().setInputFiles({
    name: "大文件测试.bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.alloc(6 * 1024 * 1024, 7),
  });
  await page.waitForTimeout(1800);
  await shot("17-transfer-dock.png");
  await page.getByRole("link", { name: "传输" }).click();
  await page.waitForTimeout(900);
  await shot("18-transfers.png");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  // 截图流程结束前清掉未完成会话，后续页面刷新不会恢复出失败任务。
  const leftoverUploads = await api("GET", "/api/v1/uploads");
  for (const upload of leftoverUploads.items) {
    await api("DELETE", `/api/v1/uploads/${upload.id}`).catch(() => {});
  }

  await page.evaluate(() => {
    const raw = localStorage.getItem("pc.prefs");
    const parsed = raw ? JSON.parse(raw) : { state: {}, version: 1 };
    parsed.state = { ...parsed.state, theme: "dark" };
    localStorage.setItem("pc.prefs", JSON.stringify(parsed));
  });
  await page.goto(BASE + "/files");
  await page.waitForTimeout(700);
  await shot("07-files-dark.png");
  await page.goto(BASE + "/photos");
  await page.waitForTimeout(900);
  await waitForPhotoPreview();
  await shot("13-photos-dark.png");
  await page.goto(BASE + "/settings/account");
  await page.waitForTimeout(500);
  await shot("42-settings-account-dark.png");

  await page.evaluate(() => {
    const raw = localStorage.getItem("pc.prefs");
    const parsed = raw ? JSON.parse(raw) : { state: {}, version: 1 };
    parsed.state = { ...parsed.state, theme: "light" };
    localStorage.setItem("pc.prefs", JSON.stringify(parsed));
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(BASE + "/files");
  await page.waitForTimeout(700);
  await shot("08-files-mobile.png");
  await page.goto(BASE + "/photos");
  await page.waitForTimeout(900);
  await waitForPhotoPreview();
  await shot("14-photos-mobile.png");
  await page.goto(BASE + "/settings/account");
  await page.waitForTimeout(500);
  await shot("43-settings-mobile.png");

  // 回收站与设置：最后做破坏性准备，避免影响前面的文件与照片截图。
  await page.setViewportSize({ width: 1440, height: 900 });
  const rootNow = await api("GET", `/api/v1/nodes?parent_id=${rootId}`);
  const trashTargets = rootNow.items.filter((item) =>
    ["季度计划.txt", "收件箱"].includes(item.name),
  );
  if (trashTargets.length > 0) {
    await api("POST", "/api/v1/node-actions", {
      items: trashTargets.map((node) => ({
        node: node.id,
        revision: node.revision,
        action: "trash",
      })),
    });
  }
  await page.goto(BASE + "/trash");
  await page.waitForTimeout(900);
  await shot("19-trash.png");
  await page.getByText("季度计划.txt").first().click();
  await page.waitForTimeout(300);
  await shot("20-trash-selected.png");

  await page.goto(BASE + "/settings/account");
  await page.waitForTimeout(800);
  await shot("21-settings-account.png");
  await page.goto(BASE + "/settings/storage");
  await page.waitForTimeout(800);
  await shot("22-settings-storage.png");
  await page.goto(BASE + "/settings/users");
  await page.waitForTimeout(800);
  await shot("23-settings-users.png");

  await page.goto(BASE + "/search");
  await page.waitForTimeout(500);
  await page.getByRole("textbox", { name: "搜索文件、照片与相册" }).fill("设计");
  await page.waitForTimeout(900);
  await shot("25-search-files.png");
  await page.getByRole("checkbox", { name: /选择 设计说明/ }).click();
  await page.waitForTimeout(400);
  await shot("38-search-files-selected.png");
  await page.getByRole("checkbox", { name: /选择 设计说明/ }).click();
  await page.getByRole("tab", { name: /照片/ }).click();
  await page.getByRole("textbox", { name: "搜索文件、照片与相册" }).fill("封面");
  await page.waitForTimeout(3200);
  await shot("26-search-photos.png");
  await page.getByRole("button", { name: "选择", exact: true }).click();
  await page.locator("[data-photo-tile]").first().click();
  await page.waitForTimeout(500);
  await shot("37-search-photos-selected.png");
  await page.getByRole("button", { name: "取消选择" }).click();

  const trashAsset = photos[2];
  if (trashAsset) {
    await api("POST", "/api/v1/photo-actions", {
      action: "trash",
      items: [{ id: trashAsset.id, revision: trashAsset.revision }],
    });
  }
  await page.goto(BASE + "/photos/trash");
  await page.waitForTimeout(900);
  await shot("24-photos-trash.png");

  // 下载任务：上传一个小文件后通过内存写入器下载，展示任务面板。
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(BASE + "/files");
  await page.waitForTimeout(800);
  const downloadName = `下载示例-${Date.now().toString(36)}.txt`;
  await page.locator('input[type="file"]').first().setInputFiles({
    name: downloadName,
    mimeType: "text/plain",
    buffer: Buffer.from("下载任务截图内容\n".repeat(120)),
  });
  await page.getByText(downloadName, { exact: true }).waitFor({ timeout: 20000 });
  const downloadRow = page.locator("[data-row-index]").filter({ hasText: downloadName });
  await downloadRow.click();
  await page.getByRole("button", { name: /下载$/ }).first().click();
  await page.waitForTimeout(1400);
  await shot("32-download-task.png");
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(BASE + "/files");
  await page.waitForTimeout(800);
  await shot("28-tablet-files.png");
  await page.goto(BASE + "/photos");
  await page.waitForTimeout(900);
  await shot("29-tablet-photos.png");
  await page.goto(BASE + "/albums");
  await page.waitForTimeout(800);
  await shot("30-tablet-albums.png");
  await page.goto(BASE + "/settings/account");
  await page.waitForTimeout(500);
  await shot("44-settings-tablet.png");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(BASE + "/files");
  await page.waitForTimeout(800);
  await page.getByText("产品说明.pdf", { exact: true }).dblclick();
  await page.waitForTimeout(2600);
  await shot("31-pdf-preview.png");
  await page.keyboard.press("Escape");

  console.log("console errors:", errors.length);
  for (const message of errors.slice(0, 10)) console.log("-", message);
} catch (error) {
  console.error("FAILED", error);
  await page.screenshot({ path: resolve(OUT, "error.png") }).catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
