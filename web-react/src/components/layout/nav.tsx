import type { ReactNode } from "react";
import {
  IconArchive,
  IconCloudUploadStroked,
  IconClock,
  IconDelete,
  IconFolder,
  IconGallery,
  IconImage,
  IconHeartStroked,
} from "@douyinfe/semi-icons";

export type NavItem = {
  to: string;
  label: string;
  icon: ReactNode;
  end?: boolean;
  badgeKey?: "transfers";
};

export type NavGroup = { title: string; items: NavItem[] };

/** 一级导航只保留日常入口；低频的服务器与账户能力收纳在底部菜单。 */
export const navGroups: NavGroup[] = [
  {
    title: "工作区",
    items: [
      { to: "/files", label: "文件", icon: <IconFolder />, end: false },
      { to: "/photos", label: "照片", icon: <IconImage />, end: true },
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
        icon: <IconClock />,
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
        icon: <IconDelete />,
        end: true,
      },
      {
        to: "/transfers",
        label: "传输",
        icon: <IconCloudUploadStroked />,
        end: true,
        badgeKey: "transfers",
      },
    ],
  },
];
