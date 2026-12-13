// 在独占的 browser-test 目录中走真实浏览器分块上传，原件按流比对摘要。
import { chromium, expect } from "@playwright/test";
import { tmpdir } from "node:os";
import {
  createReadStream,
  mkdtempSync,
  rmSync,
  writeFileSync,
  truncateSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join, basename } from "node:path";
import { startServer, client, BASE } from "./lib/harness.mjs";
const server = await startServer();
const browser = await chromium.launch({ channel: "chrome" });
const scratch = mkdtempSync(join(tmpdir(), "pc-multi-"));
try {
  const ctx = await browser.newContext();
  const api = client(ctx.request);
  await api.login();
  const page = await ctx.newPage();
  await page.goto(BASE + "/#/files");
  await expect(
    page.getByRole("button", { name: "上传", exact: true }),
  ).toBeEnabled();
  const files = [256, 128, 64].map((size) => {
    const file = join(scratch, size + "-sample.bin");
    writeFileSync(file, "fixture-" + size);
    truncateSync(file, size * 1024 * 1024);
    return file;
  });
  let peak = 0;
  const active = new Set();
  page.on("request", (req) => {
    if (req.method() === "PATCH") {
      active.add(req);
      peak = Math.max(peak, active.size);
    }
  });
  page.on("requestfinished", (req) => active.delete(req));
  const start = Date.now();
  await page.locator("input[type=file]").setInputFiles(files);
  await page.goto(BASE + "/#/transfers");
  await expect(
    page.locator("main li").filter({ hasText: "已完成" }),
  ).toHaveCount(3, { timeout: 180000 });
  const elapsed = Date.now() - start;
  expect(peak).toBeGreaterThanOrEqual(2);
  const { items } = await api.get("/nodes");
  expect(items.length).toBe(3);
  for (const file of files) {
    const digest = createHash("sha256");
    for await (const chunk of createReadStream(file)) digest.update(chunk);
    const item = items.find((row) => row.name === basename(file));
    expect(item.sha256).toBe(digest.digest("hex"));
  }
  console.log(JSON.stringify({ elapsed, peak, verified: items.length }));
} finally {
  await browser.close();
  server.stop();
  rmSync(scratch, { recursive: true, force: true });
}
