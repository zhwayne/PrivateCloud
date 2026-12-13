import { useSession } from "./session";
import { defineStore } from "pinia";
import { ref, watch } from "vue";

export type ThemeMode = "light" | "dark" | "system";
export type DriveView = "list" | "grid";
export type DriveSort = "name" | "size" | "created" | "newest";

const KEY = "pc:prefs";

type RecentItem = {
  id: string;
  name: string;
  kind: "file" | "folder";
  parent: string | null;
  at: number;
};

type Persisted = {
  theme: ThemeMode;
  driveView: DriveView;
  driveSort: DriveSort;
  photoDensity: number;
  sidebarCollapsed: boolean;
  recent: RecentItem[];
  pinned: { id: string; name: string }[];
};

const defaults: Persisted = {
  theme: "system",
  driveView: "list",
  driveSort: "name",
  photoDensity: 5,
  sidebarCollapsed: false,
  recent: [],
  pinned: [],
};

function load(): Persisted {
  try {
    const raw = localStorage.getItem(KEY);
    return raw
      ? { ...defaults, ...(JSON.parse(raw) as Partial<Persisted>) }
      : { ...defaults };
  } catch {
    return { ...defaults };
  }
}

/**
 * 界面偏好：主题、视图、密度和本地快捷访问。
 * 只保存与账户无关的界面状态，退出登录时清空，避免跨账号残留。
 */
export const usePrefs = defineStore("prefs", () => {
  const session = useSession();
  const saved = load();
  const theme = ref<ThemeMode>(saved.theme);
  const driveView = ref<DriveView>(saved.driveView);
  const driveSort = ref(saved.driveSort);
  const photoDensity = ref(saved.photoDensity);
  const sidebarCollapsed = ref(saved.sidebarCollapsed);
  const recent = ref(saved.recent);
  const pinned = ref(saved.pinned);

  function persist() {
    try {
      if (!session.signedIn) {
        localStorage.removeItem(KEY);
        return;
      }
      localStorage.setItem(
        KEY,
        JSON.stringify({
          theme: theme.value,
          driveView: driveView.value,
          driveSort: driveSort.value,
          photoDensity: photoDensity.value,
          sidebarCollapsed: sidebarCollapsed.value,
          recent: recent.value,
          pinned: pinned.value,
        } satisfies Persisted),
      );
    } catch {
      // 隐私模式下写入失败不影响使用。
    }
  }

  watch(
    [
      theme,
      driveView,
      driveSort,
      photoDensity,
      sidebarCollapsed,
      recent,
      pinned,
    ],
    persist,
    {
      deep: true,
    },
  );

  /** 把主题写到根节点，组件样式只依赖 .dark 类。 */
  function applyTheme() {
    const dark =
      theme.value === "dark" ||
      (theme.value === "system" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
  }
  watch(theme, applyTheme, { immediate: true });
  window
    .matchMedia("(prefers-color-scheme: dark)")
    .addEventListener("change", applyTheme);

  function touch(node: {
    id: string;
    name: string;
    kind: "file" | "folder";
    parent: string | null;
  }) {
    recent.value = [
      { ...node, at: Date.now() },
      ...recent.value.filter((item) => item.id !== node.id),
    ].slice(0, 20);
  }

  function togglePin(id: string, name: string) {
    pinned.value = pinned.value.some((p) => p.id === id)
      ? pinned.value.filter((p) => p.id !== id)
      : [...pinned.value, { id, name }];
  }

  function isPinned(id: string) {
    return pinned.value.some((p) => p.id === id);
  }

  function reset() {
    recent.value = [];
    pinned.value = [];
  }

  return {
    theme,
    driveView,
    driveSort,
    photoDensity,
    sidebarCollapsed,
    recent,
    pinned,
    applyTheme,
    touch,
    togglePin,
    isPinned,
    reset,
  };
});
