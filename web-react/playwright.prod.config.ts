import { defineConfig, devices } from "@playwright/test";
import path from "node:path";

const baseURL = "http://127.0.0.1:18763";

/**
 * 生产构建验收：Go 直接托管 dist，不启动 Vite。
 * 用于低资源环境或发布前复核；隔离根仍由 browser-test 提供。
 */
export default defineConfig({
  testDir: "tests",
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    headless: true,
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
  },
  projects: [
    {
      name: "chrome",
      testIgnore: /cross-browser/,
      use: { ...devices["Desktop Chrome"], channel: "chrome" },
    },
    {
      name: "webkit",
      testMatch: /cross-browser/,
      use: { ...devices["Desktop Safari"] },
    },
  ],
  webServer: {
    command: "cd ../server-go && go run ./cmd/cloud browser-test",
    url: baseURL + "/api/v1/health",
    reuseExistingServer: false,
    timeout: 120_000,
    env: { PC_WEB_DIST: path.resolve(process.cwd(), "dist") },
  },
});
