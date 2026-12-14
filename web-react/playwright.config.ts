import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:5173";

/**
 * 浏览器回归只使用隔离临时根：Go browser-test 每次启动新建临时目录，
 * 测试自行完成管理员初始化，不连接日常实例。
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
  webServer: [
    {
      command: "cd ../server-go && go run ./cmd/cloud browser-test",
      url: "http://127.0.0.1:18763/api/v1/health",
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: "npm run dev -- --host 127.0.0.1",
      url: baseURL,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
