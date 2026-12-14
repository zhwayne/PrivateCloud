import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Input, Modal } from "@douyinfe/semi-ui";
import { useQuery } from "@tanstack/react-query";
import * as drive from "@/api/drive";
import { usePrefs } from "@/stores/prefs";
import {
  IconArchive,
  IconClock,
  IconDelete,
  IconFolder,
  IconGallery,
  IconHeartStroked,
  IconImage,
  IconSearch,
  IconSetting,
  IconCloudUploadStroked,
} from "@douyinfe/semi-icons";
import styles from "./CommandPalette.module.css";

type Command = { title: string; detail: string; path: string; icon: React.ReactNode; shortcut?: string; action?: "select-files" | "clear-file-selection" | "select-photos" | "toggle-theme" };
const COMMANDS: Command[] = [
  { title: "全部文件", detail: "浏览与整理网盘文件", path: "/files", icon: <IconFolder /> },
  { title: "照片时间轴", detail: "按拍摄日期浏览照片与视频", path: "/photos", icon: <IconImage /> },
  { title: "相册", detail: "管理云端相册", path: "/albums", icon: <IconGallery /> },
  { title: "收藏", detail: "查看收藏的照片", path: "/photos/favorites", icon: <IconHeartStroked /> },
  { title: "归档", detail: "查看已归档照片", path: "/photos/archive", icon: <IconArchive /> },
  { title: "最近访问", detail: "继续最近浏览的内容", path: "/recent", icon: <IconClock /> },
  { title: "回收站", detail: "恢复已移除的文件和照片", path: "/trash", icon: <IconDelete /> },
  { title: "传输任务", detail: "查看上传与下载进度", path: "/transfers", icon: <IconCloudUploadStroked /> },
  { title: "账户设置", detail: "账户资料、密码与登录安全", path: "/settings/account", icon: <IconSetting /> },
  { title: "外观设置", detail: "主题、深色浅色与照片缩略图密度", path: "/settings/appearance", icon: <IconSetting /> },
  { title: "存储与备份", detail: "磁盘空间、容量、备份和手机批次", path: "/settings/storage", icon: <IconSetting /> },
  { title: "设备管理", detail: "查看、退出或撤销已登录设备", path: "/settings/devices", icon: <IconSetting /> },
  { title: "用户管理", detail: "管理员分配和管理账户", path: "/settings/users", icon: <IconSetting /> },
  { title: "切换深浅主题", detail: "在浅色与深色外观之间切换", path: "action:toggle-theme", action: "toggle-theme", icon: <IconSetting /> },
];
const RECENT_KEY = "pc.recentCommands.v1";

function readRecent(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function CommandPalette() {
  const navigate = useNavigate();
  const location = useLocation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [recent, setRecent] = useState<string[]>(readRecent);
  const [filesSelectionCount, setFilesSelectionCount] = useState(() => Number(document.body.dataset.pcFilesSelectionCount ?? 0));
  const setTheme = usePrefs((state) => state.setTheme);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    const show = () => setOpen(true);
    window.addEventListener("privatecloud:commands", show);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("privatecloud:commands", show);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    const onSelectionCount = (event: Event) => {
      setFilesSelectionCount((event as CustomEvent<number>).detail ?? 0);
    };
    window.addEventListener("privatecloud:files-selection-count", onSelectionCount);
    return () => window.removeEventListener("privatecloud:files-selection-count", onSelectionCount);
  }, []);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const contextual = useMemo<Command[]>(() => {
    if (location.pathname.startsWith("/files")) {
      return [
        { title: "全选已加载文件", detail: "选择当前列表中已加载的项目", path: "action:select-files", action: "select-files", icon: <IconFolder /> },
        ...(filesSelectionCount > 0 ? [{ title: "清除文件选择", detail: `取消已选的 ${filesSelectionCount} 项`, path: "action:clear-file-selection", action: "clear-file-selection" as const, icon: <IconFolder /> }] : []),
      ];
    }
    if (location.pathname.startsWith("/photos")) {
      return [{ title: "进入照片选择模式", detail: "按范围选择照片并批量整理", path: "action:select-photos", action: "select-photos", icon: <IconImage /> }];
    }
    return [];
  }, [location.pathname, filesSelectionCount]);
  const folderResults = useQuery({
    queryKey: ["command-folder-search", query.trim()],
    queryFn: async () => (await drive.listNodes({ query: query.trim(), limit: 60 })).items
      .filter((node) => node.kind === "folder")
      .slice(0, 5)
      .map((node): Command => ({
        title: `打开目录：${node.name}`,
        detail: "直接跳转到此文件夹",
        path: `/files/${node.id}`,
        icon: <IconFolder />,
      })),
    enabled: open && query.trim().length > 0,
    staleTime: 20_000,
  });
  const commandList = useMemo(() => [...contextual, ...(folderResults.data ?? []), ...COMMANDS], [contextual, folderResults.data]);
  const matches = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) {
      const recentItems = recent.map((path) => commandList.find((item) => item.path === path)).filter((item): item is Command => Boolean(item));
      const contextualPaths = new Set(contextual.map((item) => item.path));
      return [...contextual, ...recentItems.filter((item) => !contextualPaths.has(item.path)), ...commandList.filter((item) => !recent.includes(item.path) && !contextualPaths.has(item.path))].slice(0, 6);
    }
    return commandList.filter((item) => `${item.title} ${item.detail} ${item.path}`.toLocaleLowerCase().includes(normalized)).slice(0, 8);
  }, [query, recent, commandList, contextual]);

  const run = (command: Command) => {
    const next = [command.path, ...recent.filter((path) => path !== command.path)].slice(0, 5);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    setRecent(next);
    setOpen(false);
    // 命令面板与业务页解耦，通过一次性事件执行当前页操作。
    if (command.action === "select-files") window.dispatchEvent(new Event("privatecloud:select-files"));
    else if (command.action === "clear-file-selection") window.dispatchEvent(new Event("privatecloud:clear-file-selection"));
    else if (command.action === "select-photos") window.dispatchEvent(new Event("privatecloud:select-photos"));
    else if (command.action === "toggle-theme") setTheme(document.body.getAttribute("theme-mode") === "dark" ? "light" : "dark");
    else navigate(command.path);
  };

  const search = () => {
    const value = query.trim();
    if (!value) return;
    setOpen(false);
    navigate(`/search?q=${encodeURIComponent(value)}`, { state: { commandPaletteSearch: true } });
  };

  const searchAlbums = () => {
    const value = query.trim();
    if (!value) return;
    setOpen(false);
    navigate(`/search?q=${encodeURIComponent(value)}&type=albums`, { state: { commandPaletteSearch: true } });
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((value) => Math.min(value + 1, matches.length + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((value) => Math.max(value - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (active === matches.length) search();
      else if (active === matches.length + 1) searchAlbums();
      else if (matches[active]) run(matches[active]);
    }
  };

  return (
    <Modal
      visible={open}
      onCancel={() => setOpen(false)}
      footer={null}
      closeIcon={null}
      title={<span className={styles.srOnly}>全局命令面板</span>}
      centered
      width={560}
      className={styles.modal}
      aria-label="全局命令面板"
    >
      <div className={styles.palette}>
        <div className={styles.inputRow}>
          <IconSearch aria-hidden className={styles.searchIcon} />
          <Input
            ref={inputRef}
            aria-label="搜索文件、照片、相册和命令"
            placeholder="搜索文件、照片、相册或输入命令…"
            value={query}
            onChange={(value) => { setQuery(value); setActive(0); }}
            onKeyDown={onKeyDown}
            className={styles.input}
          />
          <kbd>ESC</kbd>
        </div>
        <div className={styles.results} role="listbox" aria-label="命令与页面">
          {!query && matches.length > 0 ? <div className={styles.sectionLabel}>{recent.length > 0 ? "最近使用" : "快速跳转"} · 当前：{location.pathname === "/" ? "文件" : location.pathname.split("/")[1]}</div> : null}
          {matches.map((item, index) => (
            <button
              type="button"
              role="option"
              aria-selected={active === index}
              key={item.path}
              className={styles.result}
              data-active={active === index}
              onMouseEnter={() => setActive(index)}
              onClick={() => run(item)}
            >
              <span className={styles.resultIcon} aria-hidden>{item.icon}</span>
              <span className={styles.resultText}><span>{item.title}</span><small>{item.detail}</small></span>
              {item.shortcut ? <kbd>{item.shortcut}</kbd> : null}
            </button>
          ))}
          {query.trim() ? (
            <button type="button" role="option" aria-selected={active === matches.length} className={styles.result} data-active={active === matches.length} onMouseEnter={() => setActive(matches.length)} onClick={search}>
              <span className={styles.resultIcon} aria-hidden><IconSearch /></span>
              <span className={styles.resultText}><span>搜索“{query.trim()}”</span><small>同时查找文件、照片</small></span>
              <kbd>↵</kbd>
            </button>
          ) : null}
          {query.trim() ? (
            <button type="button" role="option" aria-selected={active === matches.length + 1} className={styles.result} data-active={active === matches.length + 1} onMouseEnter={() => setActive(matches.length + 1)} onClick={searchAlbums}>
              <span className={styles.resultIcon} aria-hidden><IconGallery /></span>
              <span className={styles.resultText}><span>搜索相册“{query.trim()}”</span><small>同时查找相册和相册文件夹</small></span>
              <kbd>↵</kbd>
            </button>
          ) : null}
        </div>
        <div className={styles.footer}><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>↵</kbd> 打开</span><span><kbd>⌘ K</kbd> 快速搜索</span></div>
      </div>
    </Modal>
  );
}
