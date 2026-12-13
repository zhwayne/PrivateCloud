<script setup lang="ts">
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useQuery } from "@tanstack/vue-query";
import {
  ArrowDownUp,
  Clock,
  Cloud,
  HardDrive,
  Images,
  LogOut,
  Moon,
  Monitor,
  Pin,
  Sun,
  Trash2,
  UserRound,
  Users,
  Folder,
  PanelLeft,
} from "@lucide/vue";
import { serverStatus } from "@/api/accounts";
import { formatSize } from "@/api/client";
import { useSession } from "@/stores/session";
import { usePrefs } from "@/stores/prefs";
import { useTransfers } from "@/stores/transfers";
import Button from "@/components/ui/Button.vue";
import Tooltip from "@/components/ui/Tooltip.vue";
import Progress from "@/components/ui/Progress.vue";
import { cn } from "@/lib/cn";

const props = defineProps<{ drawer?: boolean }>();
const collapsed = computed(() => !props.drawer && prefs.sidebarCollapsed);
const route = useRoute();
const router = useRouter();
const session = useSession();
const prefs = usePrefs();
const transfers = useTransfers();

const status = useQuery({
  queryKey: ["status"],
  queryFn: serverStatus,
  refetchInterval: 60_000,
});

const used = computed(() => {
  const data = status.data.value;
  return data ? data.total - data.free : 0;
});
const usedRatio = computed(() => {
  const data = status.data.value;
  return data && data.total ? (used.value / data.total) * 100 : 0;
});

type Item = {
  to: string;
  label: string;
  icon: unknown;
  badge?: number;
  match?: string;
};

const groups = computed<{ title: string; items: Item[] }[]>(() => [
  {
    title: "文件",
    items: [
      { to: "/files", label: "我的文件", icon: Folder, match: "/files" },
      { to: "/recent", label: "最近访问", icon: Clock, match: "/recent" },
    ],
  },
  {
    title: "照片",
    items: [
      { to: "/photos", label: "时间轴", icon: Images, match: "/photos" },
      { to: "/photos?trash=1", label: "照片回收站", icon: Trash2 },
      { to: "/albums", label: "相册", icon: Pin, match: "/albums" },
    ],
  },
  {
    title: "系统",
    items: [
      {
        to: "/transfers",
        label: "传输",
        icon: ArrowDownUp,
        match: "/transfers",
        badge: transfers.active || undefined,
      },
      { to: "/trash", label: "文件回收站", icon: Trash2, match: "/trash" },
      { to: "/status", label: "服务器", icon: HardDrive, match: "/status" },
      ...(session.isAdmin
        ? [
            {
              to: "/users",
              label: "用户管理",
              icon: Users,
              match: "/users",
            } as Item,
          ]
        : []),
      { to: "/account", label: "我的账号", icon: UserRound, match: "/account" },
    ],
  },
]);

function isCurrent(item: Item) {
  if (route.path === "/photos")
    return (
      item.to === (route.query.trash === "1" ? "/photos?trash=1" : "/photos")
    );
  return (
    route.path === item.to ||
    route.path.startsWith((item.match ?? item.to) + "/")
  );
}

const themes = [
  { value: "light", icon: Sun, title: "浅色" },
  { value: "dark", icon: Moon, title: "深色" },
  { value: "system", icon: Monitor, title: "跟随系统" },
] as const;

async function signOut() {
  await session.signOut();
  prefs.reset();
  transfers.reset();
  await router.replace("/login");
}
</script>

<template>
  <aside
    class="flex h-full shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-150"
    :class="collapsed ? 'w-15' : 'w-58'"
  >
    <div class="flex h-13 items-center gap-2 px-3">
      <div
        class="flex size-7 shrink-0 items-center justify-center rounded-md bg-accent text-fg-on-accent"
      >
        <Cloud class="size-4" />
      </div>
      <span
        v-if="!collapsed"
        class="truncate text-[14px] font-semibold tracking-tight"
      >
        PrivateCloud
      </span>
      <Tooltip v-if="!drawer" content="收起或展开侧栏" side="right">
        <Button
          variant="ghost"
          size="sm"
          icon
          class="ml-auto"
          aria-label="收起或展开侧栏"
          @click="prefs.sidebarCollapsed = !collapsed"
        >
          <PanelLeft />
        </Button>
      </Tooltip>
    </div>

    <nav class="min-h-0 flex-1 overflow-y-auto px-2 py-1">
      <div v-for="group in groups" :key="group.title" class="mb-3">
        <p
          v-if="!collapsed"
          class="px-2 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle"
        >
          {{ group.title }}
        </p>
        <RouterLink
          v-for="item in group.items"
          :key="item.to"
          :to="item.to"
          :title="collapsed ? item.label : undefined"
          :class="
            cn(
              'group flex h-8 items-center gap-2 rounded-md px-2 text-[13px] transition-colors',
              isCurrent(item)
                ? 'bg-accent-soft font-medium text-accent'
                : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
              collapsed && 'justify-center px-0',
            )
          "
        >
          <component :is="item.icon" class="size-4 shrink-0" />
          <span v-if="!collapsed" class="min-w-0 flex-1 truncate">{{
            item.label
          }}</span>
          <span
            v-if="item.badge && !collapsed"
            class="rounded-full bg-accent px-1.5 text-[11px] font-medium text-fg-on-accent tabular"
          >
            {{ item.badge }}
          </span>
        </RouterLink>
      </div>

      <div v-if="prefs.pinned.length && !collapsed" class="mb-3">
        <p
          class="px-2 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle"
        >
          快捷访问
        </p>
        <RouterLink
          v-for="pin in prefs.pinned"
          :key="pin.id"
          :to="'/files/' + pin.id"
          class="flex h-7 items-center gap-2 rounded-md px-2 text-[13px] text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg"
        >
          <Folder class="size-3.5 shrink-0 text-folder" />
          <span class="min-w-0 flex-1 truncate">{{ pin.name }}</span>
        </RouterLink>
      </div>
    </nav>

    <div class="border-t border-line p-2">
      <div v-if="status.data.value && !collapsed" class="px-2 pb-2">
        <div
          class="flex items-center justify-between text-[11px] text-fg-muted"
        >
          <span>存储空间</span>
          <span class="tabular"
            >{{ formatSize(status.data.value.free) }} 可用</span
          >
        </div>
        <Progress
          class="mt-1.5"
          :value="usedRatio"
          :tone="status.data.value.low_space ? 'danger' : 'accent'"
          label="已用存储空间"
        />
      </div>
      <div class="flex items-center gap-1">
        <Tooltip
          v-for="theme in themes"
          :key="theme.value"
          :content="theme.title"
          side="top"
        >
          <Button
            variant="ghost"
            size="sm"
            icon
            :active="prefs.theme === theme.value"
            :aria-label="theme.title"
            @click="prefs.theme = theme.value"
          >
            <component :is="theme.icon" />
          </Button>
        </Tooltip>
        <Tooltip content="退出登录" side="top">
          <Button
            variant="ghost"
            size="sm"
            icon
            class="ml-auto"
            aria-label="退出登录"
            @click="signOut"
          >
            <LogOut />
          </Button>
        </Tooltip>
      </div>
    </div>
  </aside>
</template>
