// 只在 browser-test 本次独占的临时库内扩充元数据，所有资源引用合成原件。
import { chromium, expect } from "@playwright/test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { startServer, makeFixtures, seed, BASE, API } from "./lib/harness.mjs";
const server = await startServer();
const browser = await chromium.launch({ channel: "chrome" });
const dir = mkdtempSync(path.join(tmpdir(), "pc-scale-"));
try {
  const ctx = await browser.newContext({
    viewport: { width: 1366, height: 768 },
  });
  await seed(ctx.request, makeFixtures(dir), { photos: 32 });
  const sub = readdirSync(server.tmp).filter((x) => x.startsWith("pc-web"));
  expect(sub.length).toBe(1);
  const db = path.join(server.tmp, sub[0], "root/db/cloud.sqlite");
  const csrf = (await (await ctx.request.get(API + "/sessions/current")).json())
    .csrf_token;
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const confirm = async (name, status = 200) => {
    const result = page.waitForResponse(
      (r) =>
        r.url().includes("/photo-selection?") &&
        r.request().method() === "POST",
    );
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name, exact: true })
      .click();
    expect((await result).status()).toBe(status);
  };
  await page.goto(BASE + "/#/trash");
  await page.getByRole("heading", { name: "文件回收站" }).waitFor();
  await page.keyboard.press("Delete");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.goto(BASE + "/#/photos?trash=1");
  await btn("清空照片回收站").click();
  await page.getByRole("alertdialog").waitFor();
  const item = (await (await ctx.request.get(API + "/assets?limit=1")).json())
    .items[0];
  const add = await ctx.request.post(API + "/photo-actions", {
    headers: {
      Origin: BASE,
      "X-CSRF-Token": csrf,
      "Idempotency-Key": randomUUID(),
    },
    data: {
      action: "trash",
      items: [{ id: item.id, revision: item.revision }],
    },
  });
  expect(add.status()).toBe(200);
  await confirm("清空照片回收站", 412);
  await btn("恢复全部").click();
  await confirm("恢复全部照片");
  console.log("冲突保护与恢复通过");
  for (const size of [10000, 50000, 100000]) {
    await page.goto("about:blank");
    execFileSync("python3", [
      "-c",
      `
import sqlite3,sys,pathlib
db=sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri()+"?mode=rw",uri=True)
db.execute("pragma foreign_keys=on")
n=db.execute("select count(*) from asset where trashed=0").fetchone()[0]
assert db.execute("select count(*) from account").fetchone()[0]==1
db.execute("""with recursive seq(i) as (select ? union all select i+1 from seq where i<?)
 insert into asset(id,owner,source,local_id,kind,version,metadata,taken)
 select printf('scale%06d',i),id,'scale',i,'photo',1,'{}',strftime('%Y-%m-%dT%H:%M:%S+00:00','2024-01-01',printf('-%d minutes',i)) from seq,account""",(n+1,int(sys.argv[2])))
db.execute("""insert into resource(id,asset,local_id,version,resource_key,role,name,media_type,position,size,digest,blob)
 select a.id,a.id,a.local_id,1,'image','photo','test.jpg','image/jpeg',0,r.size,r.digest,r.blob from asset a cross join (select * from resource where media_type='image/jpeg' limit 1) r where a.source='scale' and a.local_id+0>?""",(n,))
assert db.execute("select count(*) from resource").fetchone()[0]>=int(sys.argv[2])
db.commit()`,
      db,
      String(size),
    ]);
    const start = Date.now();
    await page.goto(BASE + "/#/photos");
    await page.locator("[data-asset] img").first().waitFor();
    const first = Date.now() - start;
    const scroll = page.locator("[data-asset]").first();
    await scroll.getByRole("checkbox").click();
    for (let i = 0; i < 5; i++) {
      const next = page.waitForResponse(
        (r) => r.url().includes("/assets?") && r.url().includes("cursor="),
      );
      await scroll.evaluate((el) => {
        while (
          el.scrollHeight <= el.clientHeight ||
          getComputedStyle(el).overflowY !== "auto"
        )
          el = el.parentElement;
        el.scrollTop = el.scrollHeight;
      });
      await next;
      await page.waitForTimeout(200);
    }
    await scroll.click({ modifiers: ["Shift"] });
    await expect(page.getByRole("toolbar")).toContainText(
      /已选 [5-9]\d\d|已选 \d{4}/,
    );
    const stats = await page.evaluate(() => ({
      dom: document.querySelectorAll("*").length,
      cells: document.querySelectorAll("[data-asset]").length,
      heap: performance.memory.usedJSHeapSize,
    }));
    expect(stats.cells).toBeLessThan(400);
    await btn("全选").click();
    await expect(page.getByRole("toolbar")).toContainText(
      "已选 " + size + " 项",
    );
    console.log(
      JSON.stringify({
        size,
        first,
        diskKiB: Number(execFileSync("du", ["-sk", path.dirname(path.dirname(db))], { encoding: "utf8" }).split("\t")[0]),
        ...stats,
        server: execFileSync(
          "ps",
          ["-o", "rss=,%cpu=", "-p", String(server.pid)],
          { encoding: "utf8" },
        ).trim(),
      }),
    );
    if (size < 100000) continue;
    // 在保留全选的情况下往返历史日期，记录浏览器堆和虚拟列表规模。
    const rounds = Number(process.env.PC_SEEK_ROUNDS || 3);
    for (let i = 0; i < rounds; i++) {
      const next = page.waitForResponse((r) =>
        r.url().includes("/assets?") && r.url().includes("seek="));
      await page.getByLabel("跳转到日期").fill("2023-12-" + String(10 + i % 20));
      expect((await next).status()).toBe(200);
      await page.locator("[data-asset] img").first().waitFor();
      await page.waitForTimeout(250);
      if (i % 20 === 0 || i === rounds - 1) {
        console.log("日期跳转", i + 1, await page.evaluate(() => [
          document.querySelectorAll("*").length, performance.memory.usedJSHeapSize,
        ]));
      }
    }
    await expect(page.getByRole("toolbar")).toContainText("已选 100000 项");
    await btn("删除").click();
    await confirm("移入照片回收站");
    await page.goto(BASE + "/#/photos?trash=1");
    await btn("清空照片回收站").click();
    await expect(page.getByRole("alertdialog")).toContainText("100000 项");
    const before = Date.now();
    await confirm("清空照片回收站");
    console.log("清空十万项", Date.now() - before);
    await expect(page.getByText("回收站是空的", { exact: true })).toBeVisible();
  }
} finally {
  await browser.close();
  server.stop();
  rmSync(dir, { recursive: true, force: true });
}
