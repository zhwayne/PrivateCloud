/**
 * 文件列表规模：多层目录与大量文件。
 * 只连接隔离 browser-test 根；所有文件共用一个小体积合成原件，用于列表与滚动测量。
 */
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { startServer, client, sha } from "./lib/harness.mjs";

const FOLDERS = Number(process.env.PC_FILE_FOLDERS ?? 12);
const FILES_PER_FOLDER = Number(process.env.PC_FILE_COUNT ?? 500);
const DEEP_FILES = Number(process.env.PC_DEEP_FILES ?? 200);
const repo = path.resolve(import.meta.dirname, "../..");
process.env.PC_WEB_DIST = path.join(repo, "web-react/dist");
const server = await startServer();
const browser = await chromium.launch({ channel: "chrome", headless: true });

try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const api = client(context.request);
  await api.login();
  const first = await api.get("/nodes?limit=1");
  const root = first.root_id;

  // 上传一个真实小文件，取得可复用的 blob，避免伪造资源行。
  const content = Buffer.from("规模测试共享内容\n".repeat(10));
  const digest = sha(content);
  const session = await api.post(
    "/uploads",
    { parent_id: root, name: "seed.txt", size: content.length, sha256: digest },
    { "Idempotency-Key": randomUUID() },
  );
  await api.patch("/uploads/" + session.id, content, {
    "Content-Type": "application/octet-stream",
    "Upload-Offset": "0",
    "Upload-Checksum": digest,
  });
  await api.post(
    "/uploads/" + session.id + "/complete",
    { sha256: digest },
    { "Idempotency-Key": randomUUID() },
  );

  const sub = readdirSync(server.tmp).filter((name) => name.startsWith("pc-web"));
  const db = path.join(server.tmp, sub[0], "root/db/cloud.sqlite");
  execFileSync("python3", [
    "-c",
    `
import sqlite3,sys,pathlib
db=sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri()+"?mode=rw",uri=True)
db.execute("pragma foreign_keys=on")
owner=db.execute("select id from account").fetchone()[0]
root=db.execute("select id from node where id=?", (owner,)).fetchone()[0]
blob=db.execute("select blob from node where name='seed.txt'").fetchone()[0]
folders=int(sys.argv[2]); count=int(sys.argv[3]); deep=int(sys.argv[4])
created=int(__import__("time").time())
for d in range(folders):
    fid="perfdir%03d" % d
    db.execute("insert into node(id,owner,parent,name,name_key,created) values(?,?,?,?,?,?)",(fid,owner,root,"目录 %03d"%(d+1),"目录 %03d"%(d+1),created))
    rows=[("perff%03d%04d"%(d,i),owner,fid,"文件-%03d-%04d.txt"%(d+1,i),"文件-%03d-%04d.txt"%(d+1,i),blob,1,created) for i in range(count)]
    db.executemany("insert into node(id,owner,parent,name,name_key,blob,revision,created) values(?,?,?,?,?,?,?,?)",rows)
prev=root
for level in range(4):
    fid="deep%02d" % level
    db.execute("insert into node(id,owner,parent,name,name_key,created) values(?,?,?,?,?,?)",(fid,owner,prev,"层级 %d"%(level+1),"层级 %d"%(level+1),created))
    prev=fid
    if level==3:
        rows=[("deepfile%04d"%i,owner,fid,"深层文件-%04d.txt"%i,"深层文件-%04d.txt"%i,blob,1,created) for i in range(deep)]
        db.executemany("insert into node(id,owner,parent,name,name_key,blob,revision,created) values(?,?,?,?,?,?,?,?)",rows)
db.commit()
print("files", db.execute("select count(*) from node where blob is not null").fetchone()[0])
`,
    db,
    String(FOLDERS),
    String(FILES_PER_FOLDER),
    String(DEEP_FILES),
  ]);

  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const measure = async (url) => {
    await page.goto("about:blank");
    const start = Date.now();
    await page.goto(server.url + url);
    await page.locator("[data-row-index]").first().waitFor();
    const firstPaint = Date.now() - start;
    const stats = await page.evaluate(() => ({
      dom: document.querySelectorAll("*").length,
      rows: document.querySelectorAll("[data-row-index]").length,
      heap: performance.memory?.usedJSHeapSize ?? 0,
    }));
    return { firstPaint, ...stats };
  };

  const rootStats = await measure("/files");
  await page.screenshot({
    path: path.join(repo, "docs/quality-review/web-react/36-files-scale.png"),
  });

  const folder = await measure("/files/perfdir000");
  const scroll = page.getByTestId("file-scroll");
  for (let i = 0; i < 3; i++) {
    await scroll.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await page.waitForTimeout(500);
  }
  const folderScrolled = await page.evaluate(() => ({
    rows: document.querySelectorAll("[data-row-index]").length,
    dom: document.querySelectorAll("*").length,
  }));

  const deep = await measure("/files/deep03");
  const report = {
    folders: FOLDERS,
    filesPerFolder: FILES_PER_FOLDER,
    deepFiles: DEEP_FILES,
    root: { ...rootStats, heap: +(rootStats.heap / 1024 / 1024).toFixed(1) },
    folder: {
      ...folder,
      heap: +(folder.heap / 1024 / 1024).toFixed(1),
      afterScroll: folderScrolled,
    },
    deep: { ...deep, heap: +(deep.heap / 1024 / 1024).toFixed(1) },
  };
  writeFileSync("/tmp/files-scale.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  await browser.close();
  server.stop();
}
