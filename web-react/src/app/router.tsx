import { createBrowserRouter, Navigate } from "react-router-dom";
import { AppShell } from "@/components/layout/AppShell";
import { FilesPage } from "@/features/files/FilesPage";
import { PhotosPage } from "@/features/photos/PhotosPage";
import { TransfersPage } from "@/features/transfers/TransfersPage";
import { AlbumsPage } from "@/features/albums/AlbumsPage";
import { AlbumPage } from "@/features/albums/AlbumPage";
import { TrashPage } from "@/features/trash/TrashPage";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { SearchPage } from "@/features/search/SearchPage";
import { RecentPage } from "@/features/recent/RecentPage";
import { LoginPage } from "@/features/auth/LoginPage";
import { SetupPage } from "@/features/auth/SetupPage";
import { NotFoundPage } from "@/features/NotFoundPage";
import { RequireAuth, RequireGuest, RequireSetup } from "./guards";

/**
 * 路由只在应用外壳内切换内容区，侧栏、传输任务和滚动容器不随页面重建。
 * 深层路径依赖服务端 SPA 回退，刷新后仍能直接打开同一目录。
 */
export const router = createBrowserRouter([
  {
    path: "/setup",
    element: (
      <RequireSetup>
        <SetupPage />
      </RequireSetup>
    ),
  },
  {
    path: "/login",
    element: (
      <RequireGuest>
        <LoginPage />
      </RequireGuest>
    ),
  },
  {
    path: "/",
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    children: [
      { index: true, element: <Navigate to="/files" replace /> },
      { path: "files", element: <FilesPage /> },
      { path: "files/:folderId", element: <FilesPage /> },
      { path: "photos", element: <PhotosPage mode="library" /> },
      { path: "photos/favorites", element: <PhotosPage mode="favorites" /> },
      { path: "photos/archive", element: <PhotosPage mode="archive" /> },
      { path: "photos/hidden", element: <PhotosPage mode="hidden" /> },
      { path: "photos/trash", element: <PhotosPage mode="trash" /> },
      { path: "albums", element: <AlbumsPage /> },
      { path: "albums/:albumId", element: <AlbumPage /> },
      { path: "trash", element: <TrashPage /> },
      { path: "transfers", element: <TransfersPage /> },
      { path: "search", element: <SearchPage /> },
      { path: "recent", element: <RecentPage /> },
      { path: "settings", element: <SettingsPage /> },
      { path: "settings/:tab", element: <SettingsPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
]);
