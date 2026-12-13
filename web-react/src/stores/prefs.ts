import { create } from "zustand";
import { persist } from "zustand/middleware";

export type ThemeMode = "light" | "dark" | "system";
export type DriveView = "list" | "grid";
export type DriveSort = "name" | "size" | "created" | "newest";

export type RecentItem = {
  id: string;
  name: string;
  kind: "file" | "folder";
  parent: string | null;
  at: number;
};

type PrefsState = {
  theme: ThemeMode;
  driveView: DriveView;
  driveSort: DriveSort;
  photoDensity: number;
  sidebarCollapsed: boolean;
  recent: RecentItem[];
  setTheme: (theme: ThemeMode) => void;
  setDriveView: (view: DriveView) => void;
  setDriveSort: (sort: DriveSort) => void;
  setPhotoDensity: (density: number) => void;
  toggleSidebar: () => void;
  touchRecent: (item: Omit<RecentItem, "at">) => void;
  clearRecent: () => void;
  reset: () => void;
};

const initial = {
  theme: "system" as ThemeMode,
  driveView: "list" as DriveView,
  driveSort: "name" as DriveSort,
  photoDensity: 1,
  sidebarCollapsed: false,
  recent: [] as RecentItem[],
};

/**
 * 界面偏好只保存在本机浏览器：主题、视图、密度与最近访问。
 * 最近访问属于个人使用习惯，不上传服务器；退出登录时清空，避免跨账号残留。
 */
export const usePrefs = create<PrefsState>()(
  persist(
    (set) => ({
      ...initial,
      setTheme: (theme) => set({ theme }),
      setDriveView: (driveView) => set({ driveView }),
      setDriveSort: (driveSort) => set({ driveSort }),
      setPhotoDensity: (photoDensity) => set({ photoDensity }),
      toggleSidebar: () =>
        set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
      touchRecent: (item) =>
        set((state) => ({
          recent: [
            { ...item, at: Date.now() },
            ...state.recent.filter((row) => row.id !== item.id),
          ].slice(0, 24),
        })),
      clearRecent: () => set({ recent: [] }),
      reset: () => set(initial),
    }),
    {
      name: "pc.prefs",
      version: 1,
      partialize: (state) => ({
        theme: state.theme,
        driveView: state.driveView,
        driveSort: state.driveSort,
        photoDensity: state.photoDensity,
        sidebarCollapsed: state.sidebarCollapsed,
        recent: state.recent,
      }),
    },
  ),
);
