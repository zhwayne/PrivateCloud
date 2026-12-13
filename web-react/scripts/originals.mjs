/**
 * 真实原件子集：上传不同尺寸与内容的合成 JPEG，测量解码、缩略图与滚动开销。
 * 只连接隔离 browser-test 根，不使用真实图库；不是十万项规模的替代。
 */
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { startServer, client, sha } from "./lib/harness.mjs";

const COUNT = Number(process.env.PC_ORIGINALS ?? 60);
const repo = path.resolve(import.meta.dirname, "../..");
const ffmpeg = existsSync(path.join(repo, "server-go/.tools/ffmpeg"))
  ? path.join(repo, "server-go/.tools/ffmpeg")
  : "ffmpeg";
const SIZES = [
  [640, 480],
  [960, 720],
  [1280, 960],
  [1600, 1200],
  [1920, 1440],
];

process.env.PC_WEB_DIST = path.join(repo, "web-react/dist");
const server = await startServer();
const browser = await chromium.launch({ channel: "chrome", headless: true });
const sourceDir = mkdtempSync(path.join(tmpdir(), "pc-originals-"));
let page;
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const api = client(context.request);
  await api.login();

  let sourceBytes = 0;
  for (let i = 0; i < COUNT; i++) {
    const [w, h] = SIZES[i % SIZES.length];
    const file = path.join(sourceDir, `original-${i}.jpg`);
    const color = (i * 2654435761) % 0xffffff;
    const color2 = (i * 40503 + 0x778899) % 0xffffff;
    execFileSync(ffmpeg, [
      "-v", "error",
      "-f", "lavfi",
      "-i", `gradients=s=${w}x${h}:c0=0x${color.toString(16).padStart(6, "0")}:c1=0x${color2.toString(16).padStart(6, "0")}:n=3:seed=${i + 1}`,
      "-frames:v", "1",
      "-q:v", "3",
      file,
    ]);
    const bytes = readFileSync(file);
    sourceBytes += bytes.length;
    const digest = sha(bytes);
    const name = `original-${String(i).padStart(4, "0")}.jpg`;
    const session = await api.post(
      "/asset-uploads",
      { name, size: bytes.length, kind: "photo", sha256: digest },
      { "Idempotency-Key": randomUUID() },
    );
    await api.patch("/uploads/" + session.id, bytes, {
      "Content-Type": "application/octet-stream",
      "Upload-Offset": "0",
      "Upload-Checksum": digest,
    });
    await api.post(
      "/uploads/" + session.id + "/complete",
      { sha256: digest },
      { "Idempotency-Key": randomUUID() },
    );
  }

  page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  const imageRequests = new Map();
  let measuredImageBytes = 0;
  let measuredImageResponses = 0;
  cdp.on("Network.responseReceived", (event) => {
    if (event.type === "Image") imageRequests.set(event.requestId, true);
  });
  cdp.on("Network.loadingFinished", (event) => {
    if (!imageRequests.has(event.requestId)) return;
    measuredImageResponses += 1;
    measuredImageBytes += event.encodedDataLength ?? 0;
  });

  const start = Date.now();
  await page.goto(server.url + "/photos");
  await page.locator("[data-photo-tile]").first().waitFor();
  const firstPaint = Date.now() - start;
  await page
    .waitForFunction(
      () => {
        const images = Array.from(
          document.querySelectorAll("[data-photo-tile] img"),
        );
        return (
          images.length > 0 &&
          images.every((image) => image.complete && image.naturalWidth > 0)
        );
      },
      null,
      { timeout: 60_000 },
    )
    .catch(() => {});
  await page.waitForTimeout(800);
  const initialImages = {
    responses: measuredImageResponses,
    bytes: measuredImageBytes,
  };

  const scroll = page.getByTestId("photo-scroll");
  for (let i = 0; i < 4; i++) {
    await scroll.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await page.waitForTimeout(400);
  }

  const stats = await page.evaluate(() => ({
    dom: document.querySelectorAll("*").length,
    tiles: document.querySelectorAll("[data-photo-tile]").length,
    heap: performance.memory?.usedJSHeapSize ?? 0,
  }));

  // 在已加载区域内做一次平滑滚动，记录 rAF 间隔。
  const frames = await page.evaluate(async () => {
    const element = document.querySelector('[data-testid="photo-scroll"]');
    if (!element) return [];
    element.scrollTop = 0;
    const samples = [];
    let previous = performance.now();
    for (let i = 0; i < 40; i++) {
      element.scrollTop += 220;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const now = performance.now();
      samples.push(now - previous);
      previous = now;
    }
    return samples;
  });
  const sorted = [...frames].sort((a, b) => a - b);
  const frame = {
    avg: frames.reduce((a, b) => a + b, 0) / Math.max(1, frames.length),
    p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
    max: sorted[sorted.length - 1] ?? 0,
  };

  await page.screenshot({
    path: path.join(repo, "docs/quality-review/web-react/34-originals.png"),
  });
  const out = {
    count: COUNT,
    sourceMiB: +(sourceBytes / 1024 / 1024).toFixed(1),
    firstPaint,
    ...stats,
    heap: +(stats.heap / 1024 / 1024).toFixed(1),
    initialImages,
    frameMs: { avg: +frame.avg.toFixed(1), p95: +frame.p95.toFixed(1), max: +frame.max.toFixed(1) },
  };
  writeFileSync("/tmp/originals.json", JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out));
} finally {
  await page?.close().catch(() => {});
  await browser.close();
  server.stop();
  rmSync(sourceDir, { recursive: true, force: true });
}
