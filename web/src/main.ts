import { createApp } from "vue";
import { createPinia } from "pinia";
import { VueQueryPlugin } from "@tanstack/vue-query";
import App from "./App.vue";
import { createAppRouter } from "./router";
import { useSession } from "./stores/session";
import "./style.css";

async function start() {
  const pinia = createPinia();
  const session = useSession(pinia);
  // 先确定登录态，再挂载路由，避免首屏闪烁到登录页。
  await session.bootstrap();

  const app = createApp(App);
  app.use(pinia);
  app.use(VueQueryPlugin);
  app.use(createAppRouter(pinia));
  app.mount("#app");
}

void start();
