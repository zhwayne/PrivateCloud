import { createApp } from "vue";
import { createPinia } from "pinia";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { createRouter, createWebHashHistory } from "vue-router";
import App from "./App.vue";
import "./style.css";

// 哈希路由允许静态部署，刷新子目录无需服务端重写。
const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: "/", redirect: "/files" },
    ...[
      "files/:id?",
      "photos",
      "trash",
      "status",
      "transfers",
      "login",
      "account",
      "users",
    ].map((path) => ({
      path: "/" + path,
      component: App,
    })),
  ],
});
createApp(App).use(router).use(createPinia()).use(VueQueryPlugin).mount("#app");
