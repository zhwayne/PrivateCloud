import type { ReactNode } from "react";
import {
  IconArchive,
  IconClockStroked,
  IconDeleteStroked,
  IconFolderStroked,
  IconGallery,
  IconImageStroked,
  IconHeartStroked,
} from "@douyinfe/semi-icons";

export type NavItem = {
  to: string;
  label: string;
  icon: ReactNode;
  end?: boolean;
};

export type NavGroup = { title: string; items: NavItem[] };

/** 一级导航只保留日常入口；低频的服务器与账户能力收纳在底部菜单。 */
export const navGroups: NavGroup[] = [
  {
    title: "工作区",
    items: [
      { to: "/files", label: "文件", icon: <IconFolderStroked />, end: false },
      { to: "/photos", label: "照片", icon: <IconImageStroked />, end: true },
      { to: "/albums", label: "相册", icon: <IconGallery />, end: false },
      {
        to: "/photos/favorites",
        label: "收藏",
        icon: <IconHeartStroked />,
        end: true,
      },
      {
        to: "/photos/archive",
        label: "归档",
        icon: <IconArchive />,
        end: true,
      },
      {
        to: "/recent",
        label: "最近",
        icon: <IconClockStroked />,
        end: true,
      },
    ],
  },
  {
    title: "更多",
    items: [
      {
        to: "/trash",
        label: "回收站",
        icon: <IconDeleteStroked />,
        end: true,
      },
    ],
  },
];
