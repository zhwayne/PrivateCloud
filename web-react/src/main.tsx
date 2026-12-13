import React from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "react-router-dom";
// React 19 移除了 findDOMNode 等旧入口，Semi 需要注入 createRoot 才能渲染浮层与弹窗。
import "@douyinfe/semi-ui/react19-adapter";
import { Providers } from "./app/Providers";
import { router } from "./app/router";
// 必须最后加载：Semi 组件的样式随组件模块导入，应用覆盖需要排在其后。
import "./styles/index.css";

const root = document.getElementById("root");
if (!root) {
  throw new Error("缺少应用挂载点");
}

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <Providers>
      <RouterProvider router={router} />
    </Providers>
  </React.StrictMode>,
);
