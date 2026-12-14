import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { enter, photoCount } from "./support";

test("隔离视觉复查", async ({ page }) => {
  test.setTimeout(240000);
  const output = process.env.PC_VISUAL_DIR ?? test.info().outputPath("visual");
  test.skip(
    !process.env.PC_VISUAL_DIR,
    "视觉样本需独立运行，避免共享其他测试的图库",
  );
  mkdirSync(output, { recursive: true });
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await enter(page);
  await page.goto("/photos");
  await expect(
    page.getByRole("button", { name: "上传照片", exact: true }).last(),
  ).toBeVisible();
  await page.screenshot({ path: output + "/empty-light-1440.png" });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/assets?*", async (route) => {
    await hold;
    await route.fulfill({ status: 403, json: { error: "forbidden" } });
  });
  const started = page.waitForRequest("**/api/v1/assets?*");
  await page.reload();
  await started;
  await page.screenshot({ path: output + "/loading-light-1440.png" });
  release();
  await expect(page.getByRole("button", { name: "重试" })).toBeVisible();
  await page.screenshot({ path: output + "/error-light-1440.png" });
  await page.unroute("**/api/v1/assets?*");
  await page.getByRole("button", { name: "重试" }).click();
  await expect(
    page.getByRole("button", { name: "上传照片", exact: true }).last(),
  ).toBeVisible();
  await page.goto("/files");
  for (const name of ["工作资料", "家庭档案", "旅行计划", "项目交付"]) {
    await page.getByRole("button", { name: "新建文件夹" }).click();
    await page.getByLabel("名称").fill(name);
    await page.getByRole("button", { name: "创建", exact: true }).click();
    await expect(page.getByText(name, { exact: true })).toBeVisible();
  }
  await page
    .locator('#main-content input[type="file"]')
    .first()
    .setInputFiles(
      [
        "项目说明.txt",
        "2026 年度支出与家庭采购记录.csv",
        "路线笔记.md",
        "设计交付清单.json",
      ].map((name) => ({
        name,
        mimeType: "text/plain",
        buffer: Buffer.from(name),
      })),
    );
  await expect(page.locator("[data-row-index]")).toHaveCount(8, {
    timeout: 30000,
  });
  const files = await page.locator("[data-row-index]").count();
  await page.goto("/photos");
  const payload = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 320;
    const ctx = canvas.getContext("2d")!;
    return Array.from({ length: 16 }, (_, i) => {
      const hue = [38, 180, 216, 16, 132, 247, 51, 195][i % 8]!;
      const sky = ctx.createLinearGradient(0, 0, 0, 320);
      sky.addColorStop(0, `hsl(${hue} 34% 57%)`);
      sky.addColorStop(1, `hsl(${hue + 25} 55% 86%)`);
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, 480, 320);
      ctx.fillStyle = "rgba(255,245,212,.82)";
      ctx.beginPath();
      ctx.arc(80 + i * 19, 60 + (i % 4) * 17, 25 + (i % 3) * 6, 0, Math.PI * 2);
      ctx.fill();
      for (let j = 0; j < 4; j++) {
        ctx.fillStyle = `hsl(${hue + j * 15} ${24 + j * 7}% ${49 - j * 9}%)`;
        ctx.beginPath();
        ctx.moveTo(0, 320);
        for (let x = 0; x <= 480; x += 12)
          ctx.lineTo(
            x,
            154 +
              j * 42 +
              Math.sin(x / (39 + j * 12) + i) * 24 +
              Math.cos(x / 19 + i) * 8,
          );
        ctx.lineTo(480, 320);
        ctx.fill();
      }
      return canvas.toDataURL("image/jpeg", 0.86).split(",")[1]!;
    });
  });
  await page.locator('input[accept="image/*,video/*"]').setInputFiles(
    payload.map((image, i) => ({
      name: `隔离景观-${i + 1}.jpg`,
      mimeType: "image/jpeg",
      buffer: Buffer.from(image, "base64"),
    })),
  );
  await expect.poll(() => photoCount(page), { timeout: 45000 }).toBe(16);
  await page.goto("/photos");
  await expect(page.locator("[data-photo-tile]").first()).toBeVisible();
  console.log({ files, photos: await photoCount(page) });
  await page.goto("/albums");
  const album = "冬日山景";
  await page.getByRole("button", { name: "新建相册" }).first().click();
  await page.getByLabel("相册名称").fill(album);
  await page.getByRole("button", { name: "创建" }).click();
  await expect(page.getByText(album, { exact: true })).toBeVisible();
  await page.goto("/photos");
  await page.getByRole("button", { name: "选择", exact: true }).click();
  for (let i = 0; i < 4; i++)
    await page.locator("[data-photo-tile]").nth(i).click();
  await page.getByRole("button", { name: "添加到相册" }).click();
  await page.getByRole("button", { name: album }).click();
  await expect(page.getByText(/已加入/)).toBeVisible();
  await page.goto("/albums");
  await page.getByText(album, { exact: true }).click();
  await expect(page.locator("[data-photo-tile]")).toHaveCount(4);
  const albumPath = new URL(page.url()).pathname;
  // 画布生成的 JPEG 不带 EXIF，仅截图时分配合成拍摄日期。
  await page.route("**/api/v1/assets?*", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.items.forEach(
      (item: { taken: string }, i: number) =>
        (item.taken = i < 7 ? "2026-12-13T10:00:00Z" : "2026-12-09T10:00:00Z"),
    );
    await route.fulfill({ response, json });
  });
  const shots = [
    ["files", "/files"],
    ["photos", "/photos"],
    ["settings", "/settings/account"],
    ["trash", "/trash"],
    ["albums", "/albums"],
    ["album", albumPath],
    ["appearance", "/settings/appearance"],
    ["storage", "/settings/storage"],
    ["devices", "/settings/devices"],
    ["users", "/settings/users"],
    ["recent", "/recent"],
    ["search", "/search"],
    ["transfers", "/transfers"],
  ] as const;
  for (const [width, height] of (process.env.PC_VISUAL_MATRIX
    ? [
        [1440, 900],
        [1280, 800],
        [1920, 1080],
        [1024, 768],
        [390, 844],
      ]
    : [[1440, 900]]) as [number, number][]) {
    await page.setViewportSize({ width, height });
    for (const theme of process.env.PC_VISUAL_MATRIX
      ? (["light", "dark"] as const)
      : (["light"] as const)) {
      await page.emulateMedia({ colorScheme: theme });
      for (const [name, route] of process.env.PC_VISUAL_MATRIX
        ? shots
        : shots.slice(0, 3)) {
        await page.goto(route);
        if (name === "album")
          await expect(page.locator("[data-photo-tile]")).toHaveCount(4);
        if (name === "photos") {
          await expect(
            page.locator("[data-photo-tile] img").first(),
          ).toBeVisible({ timeout: 20000 });
          await expect
            .poll(
              () =>
                page.locator("[data-photo-tile]").evaluateAll(
                  (tiles) =>
                    tiles.filter((tile) => {
                      const image = tile.querySelector("img");
                      return (
                        tile.getBoundingClientRect().top < innerHeight &&
                        !image?.naturalWidth
                      );
                    }).length,
                ),
              { timeout: 20000 },
            )
            .toBe(0);
          await expect(
            page.getByRole("button", { name: "选择这一天" }).first(),
          ).toBeAttached();
        }
        if (name === "files")
          await expect(
            page.getByText("项目说明.txt", { exact: true }),
          ).toBeVisible();
        await page.waitForTimeout(350);
        await page.screenshot({
          path: `${output}/${name}-${theme}-${width}.png`,
        });
        if (width === 1440 && name === "photos") {
          await page.locator("[data-photo-tile]").first().click();
          await page.getByRole("button", { name: "照片信息" }).click();
          await page.waitForTimeout(500);
          await page.screenshot({
            path: output + "/viewer-" + theme + "-1440.png",
          });
        }
        if (width === 1440 && name === "files") {
          await page.getByText("项目说明.txt", { exact: true }).click();
          await expect(
            page.getByText("已选 1 项", { exact: true }),
          ).toBeVisible();
          await page.screenshot({
            animations: "disabled",
            path: `${output}/selection-${theme}-${width}.png`,
          });
        }
        if (width === 1440 && name === "settings") {
          await page.getByRole("button", { name: "修改密码" }).click();
          await expect(page.getByRole("dialog")).toBeVisible();
          await page.screenshot({
            path: `${output}/password-${theme}-${width}.png`,
            animations: "disabled",
          });
        }
      }
    }
  }
});
