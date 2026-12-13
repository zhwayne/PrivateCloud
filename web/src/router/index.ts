import { createRouter, createWebHashHistory, type Router } from "vue-router";
import type { Pinia } from "pinia";
import { useSession } from "@/stores/session";
import FilesView from "@/views/FilesView.vue";
import RecentView from "@/views/RecentView.vue";
import PhotosView from "@/views/PhotosView.vue";
import AlbumsView from "@/views/AlbumsView.vue";
import TransfersView from "@/views/TransfersView.vue";
import TrashView from "@/views/TrashView.vue";
import StatusView from "@/views/StatusView.vue";
import UsersView from "@/views/UsersView.vue";
import AccountView from "@/views/AccountView.vue";
import LoginView from "@/views/LoginView.vue";

/**
 * 哈希路由允许静态部署，刷新子目录不需要服务端重写。
 * 登录态在挂载前已经读取，这里只做路由级拦截。
 */
export function createAppRouter(pinia: Pinia): Router {
  const router = createRouter({
    history: createWebHashHistory(),
    routes: [
      { path: "/", redirect: "/files" },
      { path: "/login", component: LoginView, meta: { public: true } },
      { path: "/files/:id?", component: FilesView },
      { path: "/recent", component: RecentView },
      { path: "/photos", component: PhotosView },
      { path: "/albums", component: AlbumsView },
      { path: "/transfers", component: TransfersView },
      { path: "/trash", component: TrashView },
      { path: "/status", component: StatusView },
      { path: "/users", component: UsersView },
      { path: "/account", component: AccountView },
      { path: "/:pathMatch(.*)*", redirect: "/files" },
    ],
  });

  router.beforeEach((to) => {
    const session = useSession(pinia);
    if (to.meta.public) return session.signedIn ? "/files" : true;
    return session.signedIn ? true : "/login";
  });

  return router;
}
