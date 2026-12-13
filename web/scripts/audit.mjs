// 以真实用户身份走一遍当前系统并截图，作为质量审查与视觉回归的证据。
// 用法：node scripts/audit.mjs [输出目录] [照片数量]
// 只使用隔离实例与合成素材，不触碰本机 data/ 与任何真实照片。
import { chromium } from "playwright";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startServer, makeFixtures, seed, BASE } from "./lib/harness.mjs";

const out = path.resolve(process.argv[2] ?? "../docs/quality-review/after");
const photoCount = Number(process.argv[3] ?? 48);
mkdirSync(out, { recursive: true });

const server = await startServer();
const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
  locale: "zh-CN",
});
const page = await context.newPage();
const consoleErrors = [];
page.on("response", (r) => {
  if (r.status() >= 400)
    consoleErrors.push(r.status() + " " + new URL(r.url()).pathname);
});
page.on("pageerror", (e) => consoleErrors.push(String(e)));
page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));

const metrics = {};

async function settle() {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(500);
  // 缩略图由服务端异步生成，组件在生成期间渲染骨架屏。
  // 必须等骨架屏消失且图片解码完成再截图，否则会把加载态当成产品形态。
  await page
    .waitForFunction(
      () => {
        const pending = document.querySelectorAll(".animate-pulse").length;
        const imgs = [...document.images].filter((i) => i.currentSrc);
        return (
          pending === 0 && imgs.every((i) => i.complete && i.naturalWidth > 0)
        );
      },
      null,
      { timeout: 90_000 },
    )
    .catch(() => {});
  await page.waitForTimeout(400);
}

async function shot(name, url, prepare) {
  const started = Date.now();
  if (url) await page.goto(BASE + "/#" + url);
  await settle();
  if (prepare) await prepare();
  await page.waitForTimeout(300);
  metrics[name] = {
    ...(await page.evaluate(() => ({
      dom: document.querySelectorAll("*").length,
      images: document.images.length,
      text: document.body.innerText.slice(0, 200).replace(/\n+/g, " | "),
    }))),
    loadMs: Date.now() - started,
  };
  await page.screenshot({ path: path.join(out, name + ".png") });
  console.log("captured", name);
}

try {
  const fixtures = makeFixtures(
    mkdtempSync(path.join(tmpdir(), "pc-fixture-")),
  );
  const started = Date.now();
  const tree = await seed(context.request, fixtures, { photos: photoCount });
  const seedSeconds = (Date.now() - started) / 1000;

  await shot("01-files-list", "/files");
  await shot("02-files-folder", "/files/" + tree.design);
  await shot("03-files-nested", "/files/" + tree.year);

  await shot("04-files-grid", "/files", async () => {
    await page.getByRole("button", { name: "网格视图" }).click();
    await settle();
  });

  await shot("05-files-selection", null, async () => {
    await page.getByRole("button", { name: "列表视图" }).click();
    await settle();
    const rows = page.locator("[data-node-row]");
    await rows.nth(0).click();
    await rows.nth(2).click({ modifiers: ["Shift"] });
  });

  await shot("06-files-context-menu", null, async () => {
    await page.locator("[data-node-row]").nth(1).click({ button: "right" });
    await page.waitForTimeout(200);
  });
  await page.keyboard.press("Escape");

  await shot("07-files-preview", "/files/" + tree.design, async () => {
    await page.locator("[data-node-row]").first().dblclick();
    await page.waitForTimeout(1500);
  });
  await page.keyboard.press("Escape");

  await shot("08-photos-timeline", "/photos");
  await shot("09-photos-selection", null, async () => {
    const cells = page.locator("[data-asset]");
    await cells.nth(0).getByRole("checkbox").click();
    await cells.nth(6).click({ modifiers: ["Shift"] });
  });

  await shot("10-photo-viewer", null, async () => {
    await page.locator("[data-asset]").nth(1).dblclick();
    await page.waitForTimeout(1200);
  });
  await page.keyboard.press("Escape");

  await shot("10b-photo-trash", "/photos?trash=1");
  await shot("10c-photo-confirm", null, async () => {
    await page
      .getByRole("button", { name: "清空照片回收站", exact: true })
      .click();
    await page.getByRole("alertdialog").waitFor();
  });
  await page.keyboard.press("Escape");
  await shot("11-albums", "/albums");
  await shot("12-trash", "/trash");
  await shot("13-transfers", "/transfers");
  await shot("14-status", "/status");
  await shot("15-users", "/users");
  await shot("16-account", "/account");
  await shot("17-recent", "/recent");

  await shot("18-dark-files", "/files", async () => {
    await page.getByRole("button", { name: "深色" }).click();
    await settle();
  });
  await shot("19-dark-photos", "/photos");
  await page.getByRole("button", { name: "浅色" }).click();

  await page.setViewportSize({ width: 1024, height: 720 });
  await shot("20-files-1024", "/files");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot("21-files-390", "/files");
  await shot("21b-photos-390", "/photos");
  await shot("21c-nav-390", null, () =>
    page.getByRole("button", { name: "打开导航" }).click(),
  );
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 900 });

  // 退出登录后检查登录页。
  await shot("22-login", "/files", async () => {
    await page.getByRole("button", { name: "退出登录" }).click();
    await page.waitForTimeout(800);
  });

  const report = {
    generatedAt: new Date().toISOString(),
    seedSeconds,
    photoCount,
    metrics,
    consoleErrors,
  };
  writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ seedSeconds, consoleErrors }, null, 2));
} finally {
  await context.close();
  await browser.close();
  server.stop();
  process.exit(0);
}
