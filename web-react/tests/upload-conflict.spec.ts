import { expect, test } from "@playwright/test";
import { enter } from "./support";

test("同名上传冲突可重命名后完成", async ({ page }) => {
  test.setTimeout(90_000);
  await enter(page);
  const suffix = Date.now().toString(36);
  const name = `上传冲突-${suffix}.txt`;
  const renamed = `上传冲突-重命名-${suffix}.txt`;
  const body = Buffer.from("同名上传内容\n".repeat(20));

  const upload = async () => {
    await page
      .locator('#main-content input[type="file"]')
      .first()
      .setInputFiles({ name, mimeType: "text/plain", buffer: body });
  };

  await upload();
  await expect(
    page.locator("[data-row-index]").filter({ hasText: name }),
  ).toBeVisible({ timeout: 30_000 });

  await upload();
  const dock = page.getByRole("region", { name: "传输任务" });
  await expect(dock.getByText("名称冲突").first()).toBeVisible({
    timeout: 30_000,
  });
  await dock.getByRole("button", { name: "重命名" }).click();
  await page.getByLabel("保存为新名称").fill(renamed);
  await page.getByRole("button", { name: "重命名并完成" }).click();
  await expect(dock.getByText("已完成").first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    page.locator("[data-row-index]").filter({ hasText: renamed }),
  ).toBeVisible({ timeout: 20_000 });
});
