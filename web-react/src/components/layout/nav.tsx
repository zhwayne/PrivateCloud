import type { ReactNode } from "react";
import {
  IconArchive,
  IconFolder,
  IconGallery,
  IconHeartStroked,
} from "@douyinfe/semi-icons";

export type NavItem = {
  to: string;
  label: string;
  icon: ReactNode;
  end?: boolean;
  badge?: number;
};

export type NavGroup = { title: string; items: NavItem[] };

/** 一级导航只保留日常入口；低频的服务器与账户能力收纳在底部菜单。 */
export const navGroups: NavGroup[] = [
  {
    title: "工作区",
    items: [
      { to: "/files", label: "文件", icon: <IconFolder />, end: false },
      { to: "/photos", label: "照片", icon: <IconGallery />, end: true },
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
    ],
  },
];
