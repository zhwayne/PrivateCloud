// 隔离审查与回归用的夹具：启动浏览器测试实例、生成合成素材、按真实协议写入数据。
// 只使用合成数据，不触碰本机 data/ 与任何真实照片。
import { createServer } from "node:net";
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const BASE = "http://127.0.0.1:18763";
export const API = BASE + "/api/v1";
export const PASSWORD = "isolated_browser_fixture";

const repo = path.resolve(import.meta.dirname, "../../..");
const ffmpeg = existsSync(path.join(repo, "server-go/.tools/ffmpeg"))
  ? path.join(repo, "server-go/.tools/ffmpeg")
  : "ffmpeg";

export const sha = (buf) => createHash("sha256").update(buf).digest("hex");

/** 启动隔离的浏览器测试实例，数据根为系统临时目录，进程退出即清理。 */
export async function startServer() {
  // 先编译成可执行文件再启动：go run 的子进程在 kill 后仍会占住端口。
  const bin = path.join(mkdtempSync(path.join(tmpdir(), "pc-bin-")), "cloud");
  execFileSync("go", ["build", "-o", bin, "./cmd/cloud"], {
    cwd: path.join(repo, "server-go"),
    stdio: "inherit",
  });
  await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(18763, "127.0.0.1", () => probe.close(resolve));
  });
  const tmp = mkdtempSync(path.join(tmpdir(), "pc-isolated-"));
  const child = spawn(bin, ["browser-test"], {
    cwd: path.join(repo, "server-go"),
    env: { ...process.env, TMPDIR: tmp },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => (log = (log + d).slice(-4096)));
  child.stderr.on("data", (d) => (log += d));
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const res = await fetch(API + "/health");
      if (res.ok) break;
    } catch {
      /* 尚未就绪 */
    }
    if (Date.now() > deadline || child.exitCode !== null) {
      child.kill("SIGKILL");
      throw new Error("隔离服务启动失败\n" + log);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return {
    url: BASE,
    tmp,
    pid: child.pid,
    stop: () => child.kill("SIGTERM"),
  };
}

/** 生成合成图片、视频与文档，供网盘与图库共用。 */
export function makeFixtures(dir) {
  mkdirSync(dir, { recursive: true });
  const run = (args) => execFileSync(ffmpeg, ["-v", "error", ...args]);
  const palettes = [
    ["0x2a6f97", "0xf4a261"],
    ["0x1d3557", "0xe63946"],
    ["0x2d6a4f", "0xd8f3dc"],
    ["0x6d597a", "0xeaac8b"],
    ["0x003049", "0x98c1d9"],
    ["0x7f5539", "0xffd166"],
    ["0x3d405b", "0x81b29a"],
    ["0x264653", "0xe9c46a"],
  ];
  const images = palettes.map(([c0, c1], i) => {
    const file = path.join(dir, `photo-${i + 1}.jpg`);
    run([
      "-f",
      "lavfi",
      "-i",
      `gradients=s=1280x960:c0=${c0}:c1=${c1}:n=2`,
      "-frames:v",
      "1",
      "-q:v",
      "3",
      file,
    ]);
    return file;
  });
  const png = path.join(dir, "design.png");
  run([
    "-f",
    "lavfi",
    "-i",
    "gradients=s=1600x1200:c0=0x0f172a:c1=0x38bdf8:n=2",
    "-frames:v",
    "1",
    png,
  ]);
  const video = path.join(dir, "clip.mp4");
  run([
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=960x540:d=3",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    video,
  ]);
  const text = path.join(dir, "notes.txt");
  writeFileSync(
    text,
    "会议纪要\n\n- 确认网盘与图库的验收范围\n- 明确回收站保留期限\n",
  );
  const csv = path.join(dir, "budget.csv");
  writeFileSync(csv, "项目,季度,金额\n存储,2026Q4,1200\n备份,2026Q4,480\n");
  const md = path.join(dir, "README.md");
  writeFileSync(md, "# 私人云\n\n家庭局域网内的私人云存储。\n");
  const pdf = path.join(dir, "report.pdf");
  writeFileSync(pdf, minimalPdf());
  const zip = path.join(dir, "backup.zip");
  writeFileSync(zip, Buffer.alloc(2 * 1024 * 1024, 9));
  const big = path.join(dir, "archive.bin");
  writeFileSync(big, Buffer.alloc(12 * 1024 * 1024, 3));
  return { images, png, video, text, csv, md, pdf, zip, big };
}

/** 手写最小可解析 PDF，避免依赖额外工具。 */
function minimalPdf() {
  const objects = [
    "1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj",
    "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj",
    "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj",
    "4 0 obj<</Length 96>>stream\nBT /F1 24 Tf 72 720 Td (PrivateCloud quarterly report) Tj ET\nendstream endobj",
    "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj",
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (const o of objects) {
    offsets.push(Buffer.byteLength(body));
    body += o + "\n";
  }
  const start = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets.slice(1))
    body += String(off).padStart(10, "0") + " 00000 n \n";
  body += `trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(body);
}

/** 带 Origin 与 CSRF 的写请求封装，保持与浏览器一致的协议语义。 */
export function client(request) {
  let csrf = "";
  const write =
    (method) =>
    async (path, data, headers = {}) => {
      const res = await request[method](API + path, {
        headers: { Origin: BASE, "X-CSRF-Token": csrf, ...headers },
        data,
      });
      if (!res.ok())
        throw new Error(
          `${method} ${path} -> ${res.status()} ${await res.text()}`,
        );
      return res.status() === 204 ? null : res.json();
    };
  return {
    get: async (path) => {
      const res = await request.get(API + path);
      if (!res.ok()) throw new Error(`GET ${path} -> ${res.status()}`);
      return res.json();
    },
    post: write("post"),
    patch: write("patch"),
    put: write("put"),
    del: write("delete"),
    async login() {
      // 初始化要求本机回环来源且不带凭证；已初始化时返回 409，可忽略。
      await request.post(API + "/setup", {
        headers: { Origin: BASE },
        data: { password: PASSWORD },
      });
      const res = await request.post(API + "/sessions", {
        headers: { Origin: BASE },
        data: { username: "admin", password: PASSWORD },
      });
      if (!res.ok()) throw new Error("登录失败 " + (await res.text()));
      csrf = (await this.get("/sessions/current")).csrf_token;
      return csrf;
    },
    /** 按分块协议上传一个文件，返回创建的节点。 */
    async upload(parent, name, buf) {
      const digest = sha(buf);
      const session = await this.post(
        "/uploads",
        { parent_id: parent, name, size: buf.length, sha256: digest },
        { "Idempotency-Key": randomUUID() },
      );
      for (let offset = 0; offset < buf.length;) {
        const part = buf.subarray(offset, offset + session.max_chunk_size);
        await this.patch("/uploads/" + session.id, part, {
          "Content-Type": "application/octet-stream",
          "Upload-Offset": String(offset),
          "Upload-Checksum": sha(part),
        });
        offset += part.length;
      }
      return this.post(
        "/uploads/" + session.id + "/complete",
        { sha256: digest },
        { "Idempotency-Key": randomUUID() },
      );
    },
  };
}

/** 写入有代表性的网盘目录树、图库时间轴、云端相册与回收站内容。 */
export async function seed(request, fx, opts = {}) {
  const api = client(request);
  await api.login();
  const photos = opts.photos ?? 48;
  const root = (await api.get("/nodes")).root_id;
  const mkdir = async (parent, name) =>
    api.post(
      "/nodes",
      { parent_id: parent, name },
      { "Idempotency-Key": randomUUID() },
    );
  const read = (file) => readFileSync(file);
  const projects = (await mkdir(root, "项目资料")).id;
  const year = (await mkdir(projects, "2026")).id;
  const design = (await mkdir(root, "设计稿")).id;
  const travel = (await mkdir(root, "旅行照片")).id;
  await mkdir(root, "归档");
  await api.upload(year, "季度报告.pdf", read(fx.pdf));
  await api.upload(year, "预算表.csv", read(fx.csv));
  await api.upload(projects, "会议纪要.txt", read(fx.text));
  await api.upload(root, "README.md", read(fx.md));
  await api.upload(root, "演示视频.mp4", read(fx.video));
  await api.upload(root, "数据备份.zip", read(fx.zip));
  await api.upload(design, "首页.png", read(fx.png));
  await api.upload(design, "详情页.jpg", read(fx.images[0]));
  await api.upload(design, "图标规范.jpg", read(fx.images[1]));
  for (let i = 2; i < 8; i++)
    await api.upload(travel, `海岸-${i - 1}.jpg`, read(fx.images[i]));
  // 回收站里放两个可恢复项，便于审查恢复与清空流程。
  const trashed = await api.upload(root, "旧版方案.txt", read(fx.text));
  await api.upload(root, "废弃草稿.md", read(fx.md));
  const nodes = await api.get("/nodes?limit=200");
  const stale = nodes.items.filter((n) =>
    ["旧版方案.txt", "废弃草稿.md"].includes(n.name),
  );
  await api.post(
    "/node-actions",
    {
      items: stale.map((n) => ({
        node: n.id,
        revision: n.revision,
        action: "trash",
      })),
    },
    { "Idempotency-Key": randomUUID() },
  );
  void trashed;

  await seedPhotos(api, fx, photos);
  return { root, projects, year, design, travel };
}

async function seedPhotos(api, fx, count) {
  const { readFileSync } = await import("node:fs");
  const login = await fetch(API + "/device-sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "admin",
      password: PASSWORD,
      label: "审查夹具设备",
    }),
  });
  const token = (await login.json()).access_token;
  const auth = { Authorization: "Bearer " + token };
  const post = async (path, data) => {
    const res = await fetch(API + path, {
      method: "POST",
      headers: {
        ...auth,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify(data),
    });
    if (!res.ok)
      throw new Error(`POST ${path} ${res.status} ${await res.text()}`);
    return res.json();
  };
  const buffers = fx.images.map((f) => readFileSync(f));
  const video = readFileSync(fx.video);
  // 拍摄时间按天成簇分布，再跨月、跨年拉开，覆盖日/月/年分组与跨分组选择。
  const start = Date.UTC(2026, 10, 20, 9, 0, 0);
  const dayOffsets = [
    0, 1, 2, 3, 10, 11, 40, 41, 42, 120, 121, 200, 365, 366, 400, 500,
  ];
  const assets = [];
  for (let i = 0; i < count; i++) {
    const day =
      dayOffsets[Math.floor(i / 8) % dayOffsets.length] +
      Math.floor(i / 8 / dayOffsets.length) * 730;
    const taken = new Date(
      start - day * 86400_000 + (i % 8) * 2 * 3600_000,
    ).toISOString();
    const buf = buffers[i % buffers.length];
    const isVideo = i % 16 === 5;
    const isLive = i % 16 === 9;
    const resources = isVideo
      ? [
          {
            key: "original",
            role: "original",
            name: `clip-${i}.mp4`,
            media_type: "video/mp4",
            size: video.length,
            sha256: sha(video),
          },
        ]
      : isLive
        ? [
            {
              key: "photo",
              role: "photo",
              name: `live-${i}.jpg`,
              media_type: "image/jpeg",
              size: buf.length,
              sha256: sha(buf),
            },
            {
              key: "pairedVideo",
              role: "pairedVideo",
              name: `live-${i}.mp4`,
              media_type: "video/mp4",
              size: video.length,
              sha256: sha(video),
            },
          ]
        : [
            {
              key: "original",
              role: "original",
              name: `IMG_${String(1000 + i)}.jpg`,
              media_type: "image/jpeg",
              size: buf.length,
              sha256: sha(buf),
            },
          ];
    assets.push({
      local_id: "A" + i,
      kind: isVideo ? "video" : isLive ? "live" : "photo",
      version: 1,
      taken,
      metadata: {
        width: 1280,
        height: 960,
        latitude: 30.2 + (i % 5) * 0.05,
        longitude: 120.1 + (i % 5) * 0.05,
        screenshot: i % 16 === 3,
      },
      removed: false,
      resources,
    });
  }
  const batch = await post("/backup-batches", {
    batch_id: "audit-" + randomUUID(),
    epoch: "audit-epoch",
    base_sequence: 0,
    access: "full",
    assets_enumerated: true,
    enumerated: true,
    final_page: true,
    unread: 0,
    failures: 0,
    assets,
    collections: [
      { local_id: "C1", kind: "album", title: "相机胶卷" },
      { local_id: "C2", kind: "album", title: "旅行" },
    ],
    members: assets.map((a, i) => ({
      album: i % 3 === 0 ? "C2" : "C1",
      asset: a.local_id,
      position: i,
      removed: false,
    })),
  });
  const bytes = new Map();
  for (const a of assets)
    for (const r of a.resources)
      bytes.set(
        `${a.local_id}:${r.key}`,
        r.media_type === "video/mp4"
          ? video
          : buffers[Number(a.local_id.slice(1)) % buffers.length],
      );
  for (const slot of batch.slots) {
    const row = await post(`/backup-batches/${batch.id}/slots/${slot.id}`, {});
    const buf = bytes.get(`${slot.local_id}:${slot.resource_key}`);
    const res = await fetch(API + "/uploads/" + row.id, {
      method: "PATCH",
      headers: {
        ...auth,
        "Content-Type": "application/octet-stream",
        "Upload-Offset": "0",
        "Upload-Checksum": sha(buf),
      },
      body: buf,
    });
    if (res.status !== 204) throw new Error("分块上传失败 " + res.status);
    await post("/uploads/" + row.id + "/complete", {});
  }
  await post(`/backup-batches/${batch.id}/complete`, {});

  // 云端自建相册与文件夹，验证整理流程。
  const folder = await api.post(
    "/album-folders",
    { title: "家庭" },
    { "Idempotency-Key": randomUUID() },
  );
  const timeline = await api.get("/assets?limit=40");
  const picks = timeline.items
    .slice(0, 12)
    .map((a) => ({ id: a.id, revision: a.revision }));
  await api.post(
    "/photo-actions",
    { action: "create_album", title: "精选", items: picks },
    { "Idempotency-Key": randomUUID() },
  );
  const albums = await api.get("/albums");
  const album = albums.items.find((a) => a.title === "精选");
  if (album && folder)
    await api.patch(
      "/albums/" + album.id,
      { title: album.title, parent: folder.id },
      { "If-Match": String(album.revision) },
    );
  // 每次动作前重新读取版本：整理动作会改变资产版本，复用旧快照会得到 412。
  const fresh = async () => (await api.get("/assets?limit=200")).items;
  const fav = await fresh();
  await api.post(
    "/photo-actions",
    {
      action: "favorite",
      items: fav.slice(0, 6).map((a) => ({ id: a.id, revision: a.revision })),
    },
    { "Idempotency-Key": randomUUID() },
  );
  const bin = await fresh();
  await api.post(
    "/photo-actions",
    {
      action: "trash",
      items: bin.slice(-3).map((a) => ({ id: a.id, revision: a.revision })),
    },
    { "Idempotency-Key": randomUUID() },
  );
}
