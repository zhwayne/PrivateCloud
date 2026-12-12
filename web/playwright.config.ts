import { defineConfig } from "@playwright/test";
const baseURL = "http://127.0.0.1:18763";
export default defineConfig({
  testDir: "tests",
  workers: 1,
  timeout: 45000,
  use: { baseURL, channel: "chrome", headless: true },
  webServer: {
    command:
      "cd ../server && PYTHONPATH=. .venv/bin/python ../web/tests/serve.py",
    url: baseURL + "/api/v1/health",
    reuseExistingServer: false,
  },
});
