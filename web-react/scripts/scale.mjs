/**
 * 图库规模验收：在独立临时根写入共享原件的合成元数据，测量首屏、滚动、选择与资源占用。
 * 只连接 browser-test 临时根与本地 Vite 代理，不使用真实图库。
 */
import { chromium, expect } from "@playwright/test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  startServer,
  makeFixtures,
  client,
  BASE,
  API,
} from "./lib/harness.mjs";

const WEB = process.env.PC_SCALE_WEB ?? "";
const SOAK_SECONDS = Number(process.env.PC_SCALE_SOAK ?? 0);
const COLD_CACHE = process.env.PC_SCALE_COLD === "1";
const sizes = (process.env.PC_SCALE_SIZES ?? "10000")
  .split(",")
  .map(Number)
  .filter(Boolean);

// 默认用生产构建与同源 Go 静态托管测量，避免 Vite 开发服务器的开销。
const repo = path.resolve(import.meta.dirname, "../..");
if (!process.env.PC_SCALE_WEB) {
  process.env.PC_WEB_DIST = path.join(repo, "web-react/dist");
}
const server = await startServer();
const web = process.env.PC_SCALE_WEB || server.url;
const browser = await chromium.launch({ channel: "chrome", headless: true });
const dir = mkdtempSync(path.join(tmpdir(), "pc-react-scale-"));
const report = [];

try {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 768 },
    locale: "zh-CN",
  });
  const api = client(context.request);
  await api.login();

  // 先上传一张合成 JPEG，作为所有规模行的共享原件。
  const fixtures = makeFixtures(dir);
  const jpeg = fixtures.images[0];
  const digest = (await import("node:crypto")).createHash("sha256").update(jpeg).digest("hex");
  const session = await api.post(
    "/asset-uploads",
    { name: "scale-base.jpg", size: jpeg.length, kind: "photo", sha256: digest },
    { "Idempotency-Key": randomUUID() },
  );
  await api.patch("/uploads/" + session.id, jpeg, {
    "Content-Type": "application/octet-stream",
    "Upload-Offset": "0",
    "Upload-Checksum": digest,
  });
  await api.post(
    "/uploads/" + session.id + "/complete",
    { sha256: digest },
    { "Idempotency-Key": randomUUID() },
  );

  const sub = readdirSync(server.tmp).filter((x) => x.startsWith("pc-web"));
  const db = path.join(server.tmp, sub[0], "root/db/cloud.sqlite");
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Network.enable");
  const coldSize = COLD_CACHE ? sizes[0] : undefined;

  for (const size of sizes) {
    execFileSync("python3", [
      "-c",
      `
import sqlite3,sys,pathlib
db=sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri()+"?mode=rw",uri=True)
db.execute("pragma foreign_keys=on")
target=int(sys.argv[2])
n=db.execute("select count(*) from asset where trashed=0").fetchone()[0]
assert db.execute("select count(*) from account").fetchone()[0]==1
if n>target: raise SystemExit("已超过目标规模")
if n<target:
    db.execute("""with recursive seq(i) as (select ? union all select i+1 from seq where i<?)
     insert into asset(id,owner,source,local_id,kind,version,metadata,taken)
     select printf('scale%06d',i),id,'scale',i,'photo',1,'{}',
     strftime('%Y-%m-%dT%H:%M:%S+00:00','2024-01-01',printf('-%d minutes',i)) from seq,account""",(n+1,target))
    db.execute("""insert into resource(id,asset,local_id,version,resource_key,role,name,media_type,position,size,digest,blob)
     select a.id,a.id,a.local_id,1,'image','photo','test.jpg','image/jpeg',0,r.size,r.digest,r.blob
     from asset a cross join (select * from resource where media_type='image/jpeg' limit 1) r
     where a.source='scale' and a.local_id+0>?""",(n,))
db.commit()
print(db.execute("select count(*) from asset where trashed=0").fetchone()[0])`,
      db,
      String(size),
    ]);

    if (size === coldSize) {
      await cdp.send("Network.clearBrowserCache");
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    }
    await page.goto("about:blank");
    const start = Date.now();
    await page.goto(web + "/photos");
    await page.locator('[data-photo-tile]').first().waitFor();
    const firstPaint = Date.now() - start;

    // 合成条目从 scale000002 起，每分钟一项，区间端点包含在计数内。
    await page.getByRole("button", { name: "选择", exact: true }).click();
    await page.locator('[data-selectable-id="scale000002"]').click();
    // 连续向下翻页，观察虚拟化边界与请求节奏。
    const scroll = page.getByTestId("photo-scroll");
    for (let i = 0; i < 5; i++) {
      const next = page.waitForResponse(
        (r) => r.url().includes("/assets?") && r.url().includes("cursor="),
      );
      await scroll.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await next;
      await page.waitForTimeout(200);
    }

    const endpoint = page.locator('[data-photo-tile][data-selectable-id^="scale"]').first();
    const index = Number((await endpoint.getAttribute("data-selectable-id")).slice(5));
    expect(index).toBeGreaterThan(100);
    await endpoint.click({ modifiers: ["Shift"] });
    const rangeCount = index - 1;
    await expect(page.getByText(`已选 ${rangeCount} 项`, { exact: true })).toBeVisible();
    await page.keyboard.press("Meta+a");
    await expect(page.getByText(`已选 ${size} 项`)).toBeVisible({ timeout: 30_000 });

    await endpoint.click();
    await expect(page.getByText(`已选 ${size - 1} 项`, { exact: true })).toBeVisible();
    const stats = await page.evaluate(() => ({
      dom: document.querySelectorAll("*").length,
      tiles: document.querySelectorAll('[data-photo-tile]').length,
      heap: performance.memory?.usedJSHeapSize ?? 0,
    }));
    const serverPs = execFileSync("ps", [
      "-o",
      "rss=,%cpu=",
      "-p",
      String(server.pid),
    ], { encoding: "utf8" }).trim();
    const diskKiB = Number(
      execFileSync("du", ["-sk", path.dirname(path.dirname(db))], {
        encoding: "utf8",
      }).split("\t")[0],
    );
    let soak;
    if (SOAK_SECONDS > 0 && size === Math.max(...sizes)) {
      await page.keyboard.press("Escape");
      await scroll.evaluate((el) => {
        el.scrollTop = 0;
      });
      await page.waitForTimeout(500);
      const samples = [];
      const soakStart = Date.now();
      let bottom = true;
      while (Date.now() - soakStart < SOAK_SECONDS * 1000) {
        await scroll.evaluate((el, toBottom) => {
          el.scrollTop = toBottom ? el.scrollHeight : 0;
        }, bottom);
        bottom = !bottom;
        await page.waitForTimeout(600);
        samples.push(
          await page.evaluate(() => ({
            heap: performance.memory?.usedJSHeapSize ?? 0,
            dom: document.querySelectorAll("*").length,
            tiles: document.querySelectorAll("[data-photo-tile]").length,
          })),
        );
      }
      const heaps = samples.map((sample) => sample.heap);
      const doms = samples.map((sample) => sample.dom);
      soak = {
        seconds: SOAK_SECONDS,
        samples: samples.length,
        heapStartMiB: +(heaps[0] / 1024 / 1024).toFixed(1),
        heapEndMiB: +(heaps.at(-1) / 1024 / 1024).toFixed(1),
        heapMaxMiB: +(Math.max(...heaps) / 1024 / 1024).toFixed(1),
        domStart: doms[0],
        domEnd: doms.at(-1),
        domMax: Math.max(...doms),
        tilesMax: Math.max(...samples.map((sample) => sample.tiles)),
      };
    }
    const row = {
      size,
      firstPaint,
      rangeCount,
      diskKiB,
      ...stats,
      server: serverPs,
      soak,
      coldCache: size === coldSize,
    };
    if (size === coldSize) {
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: false });
    }
    report.push(row);
    console.log(JSON.stringify(row));
  }
} finally {
  await browser.close();
  server.stop();
  rmSync(dir, { recursive: true, force: true });
  if (report.length) {
    console.log("SUMMARY", JSON.stringify(report, null, 2));
  }
}
