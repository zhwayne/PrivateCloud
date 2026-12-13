import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// 开发态通过代理访问本机 Go 服务，生产由 Go 同源托管 dist。
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    port: 5173,
    strictPort: true,
    // 开发与隔离验收默认指向 web-react 的临时服务端（端口 18763）；
    // 需要连其它实例时用 PC_DEV_API 覆盖，避免误连日常实例。
    proxy: {
      "/api": {
        target: process.env.PC_DEV_API ?? "http://127.0.0.1:18763",
        changeOrigin: true,
        headers: { Origin: process.env.PC_DEV_ORIGIN ?? "http://127.0.0.1:18763" },
      },
    },
  },
  build: {
    target: "es2022",
    sourcemap: false,
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    css: false,
    setupFiles: ["./src/test/setup.ts"],
    alias: {
      // Semi 的 Lottie 组件在模块初始化时创建 canvas，jsdom 无法提供 2D 上下文。
      // 产品不使用 Lottie，测试中替换为空实现，避免整棵组件树无法加载。
      "lottie-web": fileURLToPath(new URL("./src/test/lottie-stub.ts", import.meta.url)),
    },
  },
});
