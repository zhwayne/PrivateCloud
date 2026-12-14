import { useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  IconChevronLeft,
  IconChevronRight,
  IconExit,
  IconMoon,
  IconSearch,
  IconCloudUploadStroked,
  IconSettingStroked,
  IconSun,
  IconSunStroked,
} from "@douyinfe/semi-icons";
import { Dropdown } from "@douyinfe/semi-ui";
import * as accounts from "@/api/accounts";
import { formatBytes } from "@/lib/format";
import { queryKeys } from "@/app/queryKeys";
import { usePrefs, type ThemeMode } from "@/stores/prefs";
import { useLogout, useSession } from "@/features/auth/session";
import { navGroups } from "./nav";
import { CloudMark } from "./CloudMark";
import { useTransfers } from "@/stores/transfers";
import styles from "./Sidebar.module.css";

function StorageMeter() {
  const status = useQuery({
    queryKey: queryKeys.status,
    queryFn: accounts.serverStatus,
    staleTime: 60_000,
  });
  const data = status.data;
  if (!data) {
    return (
      <div className={styles.storage}>
        <div className={styles.storageHead}>
          <span>存储空间</span>
          <span className={styles.storageValue}>—</span>
        </div>
        <div className={styles.storageTrack} />
      </div>
    );
  }
  const used = Math.max(0, data.total - data.free);
  const ratio = data.total > 0 ? used / data.total : 0;
  return (
    <div className={styles.storage} title={`磁盘已用 ${formatBytes(used)}`}>
      <div className={styles.storageHead}>
        <span>磁盘可用</span>
        <span className={styles.storageValue}>{formatBytes(data.free)}</span>
      </div>
      <div className={styles.storageTrack}>
        <div
          className={[
            styles.storageFill,
            data.low_space ? styles.storageFillWarn : "",
          ]
            .filter(Boolean)
            .join(" ")}
          style={{ width: `${Math.min(100, Math.round(ratio * 100))}%` }}
        />
      </div>
    </div>
  );
}

const themes: { value: ThemeMode; label: string; icon: React.ReactNode }[] = [
  { value: "light", label: "浅色", icon: <IconSun /> },
  { value: "dark", label: "深色", icon: <IconMoon /> },
  { value: "system", label: "跟随系统", icon: <IconSunStroked /> },
];

function AccountMenu() {
  const [open, setOpen] = useState(false);
  const session = useSession().data;
  const theme = usePrefs((state) => state.theme);
  const setTheme = usePrefs((state) => state.setTheme);
  const reset = usePrefs((state) => state.reset);
  const logout = useLogout();
  if (!session) return null;

  const menu = (
    <Dropdown.Menu>
      <Dropdown.Title>外观</Dropdown.Title>
      {themes.map((item) => (
        <Dropdown.Item
          key={item.value}
          icon={item.icon}
          active={theme === item.value}
          onClick={() => {
            setTheme(item.value);
            setOpen(false);
          }}
        >
          {item.label}
        </Dropdown.Item>
      ))}
      <Dropdown.Divider />
      <Dropdown.Item
        icon={<IconExit aria-hidden />}
        onClick={() => {
          setOpen(false);
          logout.mutate(undefined, { onSettled: reset });
        }}
      >
        退出登录
      </Dropdown.Item>
    </Dropdown.Menu>
  );

  return (
    <Dropdown
      trigger="click"
      position="bottomRight"
      visible={open}
      onVisibleChange={setOpen}
      render={menu}
    >
      <button
        type="button"
        className={styles.account}
        title="账户菜单"
        data-testid="account-menu"
      >
        <span className={styles.avatar} aria-hidden>
          {session.username.slice(0, 1) || "?"}
        </span>
        <span className={styles.accountText}>
          <span className={styles.accountName}>{session.username}</span>
          <span className={styles.accountRole}>
            {session.role === "admin" ? "管理员" : "成员"}
          </span>
        </span>
      </button>
    </Dropdown>
  );
}

type Props = {
  open: boolean;
  onClose: () => void;
};

export function Sidebar({ open, onClose }: Props) {
  const collapsed = usePrefs((state) => state.sidebarCollapsed);
  const toggle = usePrefs((state) => state.toggleSidebar);
  const [expanded, setExpanded] = useState(false);
  const { pathname } = useLocation();
  const settings = pathname.startsWith("/settings");
  const compact = settings ? !expanded : collapsed;
  const activeTransfers = useTransfers(
    (state) => state.tasks.filter((task) => task.phase !== "done").length,
  );

  return (
    <>
      <header className={styles.top}>
        <div className={styles.brandRow}>
          <div className={styles.brand}>
            <span className={styles.mark} aria-hidden>
              <CloudMark />
            </span>
            <span className={styles.name}>PrivateCloud</span>
          </div>
          <button
            type="button"
            className={styles.collapse}
            onClick={settings ? () => setExpanded(!expanded) : toggle}
            aria-label={compact ? "展开侧栏" : "收起侧栏"}
          >
            {compact ? (
              <IconChevronRight aria-hidden />
            ) : (
              <IconChevronLeft aria-hidden />
            )}
          </button>
        </div>

        <button
          type="button"
          className={styles.search}
          onClick={() => {
            window.dispatchEvent(new Event("privatecloud:commands"));
            onClose();
          }}
        >
          <IconSearch aria-hidden />
          <span className={styles.searchLabel}>
            {pathname === "/search" ? "搜索命令与设置" : "搜索文件、照片与相册"}
          </span>
          <kbd className={styles.kbd}>⌘K</kbd>
        </button>

        <div className={styles.utilities}>
          <NavLink
            className={styles.transfer}
            aria-label={activeTransfers ? "传输 " + activeTransfers : "传输"}
            title="传输"
            to="/transfers"
          >
            <IconCloudUploadStroked />
            {activeTransfers > 0 && (
              <span className={styles.badge}>{activeTransfers}</span>
            )}
          </NavLink>
          <AccountMenu />
        </div>
      </header>
      {open ? (
        <div className={styles.backdrop} onClick={onClose} aria-hidden />
      ) : null}
      <aside
        className={styles.sidebar}
        data-collapsed={compact}
        data-open={open}
      >
        <nav className={styles.nav} aria-label="主导航">
          {navGroups.map((group) => (
            <div key={group.title} className={styles.group}>
              <div className={styles.groupTitle}>{group.title}</div>
              {group.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  aria-label={item.label}
                  title={item.label}
                  onClick={onClose}
                  className={({ isActive }) =>
                    [styles.item, isActive ? styles.active : ""]
                      .filter(Boolean)
                      .join(" ")
                  }
                >
                  <span className={styles.icon} aria-hidden>
                    {item.icon}
                  </span>
                  <span className={styles.label}>{item.label}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>

        <div className={styles.bottom}>
          <NavLink
            to="/settings"
            title="设置"
            onClick={onClose}
            className={({ isActive }) =>
              [styles.item, isActive ? styles.active : ""]
                .filter(Boolean)
                .join(" ")
            }
          >
            <span className={styles.icon} aria-hidden>
              <IconSettingStroked />
            </span>
            <span className={styles.label}>设置</span>
          </NavLink>
          <StorageMeter />
        </div>
      </aside>
    </>
  );
}
