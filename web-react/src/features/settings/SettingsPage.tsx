import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Banner,
  Button,
  Empty,
  Input,
  Modal,
  Progress,
  RadioGroup,
  Skeleton,
  Switch,
  Toast,
} from "@douyinfe/semi-ui";
import { IconExit, IconRefresh, IconUserAdd } from "@douyinfe/semi-icons";
import { describe } from "@/api/client";
import * as accounts from "@/api/accounts";
import type { BackupState, ScanState, UserRow } from "@/api/types";
import { queryKeys } from "@/app/queryKeys";
import { PageHeader } from "@/components/layout/PageHeader";
import { useLogout, useSession } from "@/features/auth/session";
import { usePrefs, type ThemeMode } from "@/stores/prefs";
import { formatBytes } from "@/lib/format";
import styles from "./SettingsPage.module.css";

type TabKey = "account" | "appearance" | "storage" | "devices" | "users";

const TABS: { key: TabKey; label: string; adminOnly?: boolean }[] = [
  { key: "account", label: "账户" },
  { key: "appearance", label: "外观" },
  { key: "storage", label: "存储与备份" },
  { key: "devices", label: "已登录设备" },
  { key: "users", label: "用户管理", adminOnly: true },
];

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className={styles.field}>
      <span className={styles.label}>{label}</span>
      {children}
      {hint ? <span className={styles.hint}>{hint}</span> : null}
    </label>
  );
}

function AccountTab() {
  const session = useSession().data;
  const logout = useLogout();
  const reset = usePrefs((state) => state.reset);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);

  const closePassword = () => {
    setPasswordOpen(false);
    setCurrent("");
    setNext("");
    setConfirm("");
    setError("");
  };

  const submit = async () => {
    setError("");
    if ([...next].length < 12 || [...next].length > 256) {
      setError("新密码需要 12–256 个字符");
      return;
    }
    if (next !== confirm) {
      setError("两次输入的新密码不一致");
      return;
    }
    setBusy(true);
    try {
      await accounts.changePassword(current, next);
      Toast.success("密码已更新，其他设备需要重新登录");
      setCurrent("");
      setNext("");
      setConfirm("");
      reset();
      navigateToLogin();
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.panel}>
      <section className={styles.section}>
        <div className={styles.identity}>
          <span aria-hidden className={styles.initial}>
            {session?.username.slice(0, 1)}
          </span>
          <div className={styles.rowMain}>
            <span className={styles.rowSub}>当前账号</span>
            <strong>{session?.username ?? "—"}</strong>
          </div>
          <span className={styles.role}>
            {session?.role === "admin" ? "管理员" : "成员"}
          </span>
        </div>
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>安全</h2>
        <div className={styles.settingRow}>
          <div className={styles.rowMain}>
            <span className={styles.rowTitle}>登录密码</span>
            <span className={styles.rowSub}>修改后所有设备都需要重新登录</span>
          </div>
          <Button theme="solid" onClick={() => setPasswordOpen(true)}>
            修改密码
          </Button>
        </div>
        <Modal
          visible={passwordOpen}
          title="修改登录密码"
          onCancel={closePassword}
          width="min(456px, 94vw)"
          footer={
            <div className={styles.modalFooter}>
              <Button onClick={closePassword}>取消</Button>
              <Button
                theme="solid"
                type="primary"
                loading={busy}
                disabled={!current || !next || !confirm}
                onClick={() => void submit()}
              >
                更新密码
              </Button>
            </div>
          }
        >
          <p className={styles.sectionHint}>
            此操作会退出本账号在所有浏览器和设备上的会话。
          </p>
          <div className={styles.form}>
            <Field label="当前密码">
              <Input
                mode="password"
                aria-label="当前密码"
                value={current}
                autoComplete="current-password"
                onChange={setCurrent}
              />
            </Field>
            <Field label="新密码" hint="12–256 个字符，不能全部是空格。">
              <Input
                mode="password"
                aria-label="新密码"
                value={next}
                autoComplete="new-password"
                onChange={setNext}
              />
            </Field>
            <Field label="确认新密码">
              <Input
                mode="password"
                aria-label="确认新密码"
                value={confirm}
                autoComplete="new-password"
                onChange={setConfirm}
              />
            </Field>
            {error ? <p className={styles.error}>{error}</p> : null}
          </div>
        </Modal>
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>会话</h2>
        <div className={styles.settingRow}>
          <div className={styles.rowMain}>
            <span className={styles.rowTitle}>当前浏览器</span>
            <span className={styles.rowSub}>退出后需重新登录</span>
          </div>
          <Button
            theme="borderless"
            icon={<IconExit aria-hidden />}
            onClick={() => logout.mutate(undefined, { onSettled: reset })}
          >
            退出登录
          </Button>
        </div>
      </section>
    </div>
  );
}

function navigateToLogin() {
  // 密码更新已撤销会话，路由守卫会在下一次渲染时送回登录页。
  window.location.assign("/login");
}

function AppearanceTab() {
  const theme = usePrefs((state) => state.theme);
  const setTheme = usePrefs((state) => state.setTheme);
  const density = usePrefs((state) => state.photoDensity);
  const setDensity = usePrefs((state) => state.setPhotoDensity);
  return (
    <div className={styles.panel}>
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>主题</h2>
        <p className={styles.sectionHint}>
          跟随系统时会随 macOS 或 Windows 的深浅模式切换。
        </p>
        <RadioGroup
          type="button"
          value={theme}
          onChange={(event) => setTheme(event.target.value as ThemeMode)}
          options={[
            { label: "浅色", value: "light" },
            { label: "深色", value: "dark" },
            { label: "跟随系统", value: "system" },
          ]}
        />
      </section>
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>照片缩略图</h2>
        <RadioGroup
          type="button"
          value={String(density)}
          onChange={(event) => setDensity(Number(event.target.value))}
          options={[
            { label: "小", value: "0" },
            { label: "中", value: "1" },
            { label: "大", value: "2" },
            { label: "超大", value: "3" },
          ]}
        />
      </section>
    </div>
  );
}

function BackupCard({ backup }: { backup: BackupState | null }) {
  if (!backup) {
    return (
      <p className={styles.muted}>
        没有本地校验记录。独立副本需要在服务器上用维护命令生成并验证。
      </p>
    );
  }
  return (
    <dl className={styles.metaList}>
      <div>
        <dt>快照</dt>
        <dd>{backup.snapshot}</dd>
      </div>
      <div>
        <dt>文件数</dt>
        <dd>{backup.files}</dd>
      </div>
      <div>
        <dt>介质</dt>
        <dd>{backup.same_volume ? "源盘同卷（不证明独立）" : "不同卷"}</dd>
      </div>
      <div>
        <dt>问题</dt>
        <dd>{backup.issues}</dd>
      </div>
    </dl>
  );
}

function ScanList({ scans }: { scans: ScanState[] }) {
  if (scans.length === 0) {
    return <p className={styles.muted}>还没有已发布的手机备份批次。</p>;
  }
  return (
    <div className={styles.scans}>
      {scans.map((scan) => (
        <div key={`${scan.device}:${scan.epoch}`} className={styles.scan}>
          <div className={styles.scanHead}>
            <span className={styles.scanDevice}>{scan.device}</span>
            <span className={styles.scanSeq}>序号 {scan.sequence}</span>
          </div>
          <div className={styles.scanMeta}>
            <span>授权：{scan.access}</span>
            <span>完成：{scan.completed ? "是" : "否"}</span>
            <span>未读：{scan.unread}</span>
            <span>失败：{scan.failures}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

function StorageTab() {
  const session = useSession().data;
  const status = useQuery({
    queryKey: queryKeys.status,
    queryFn: accounts.serverStatus,
    staleTime: 30_000,
  });
  if (status.isPending) {
    return <Skeleton placeholder={<Skeleton.Paragraph rows={8} />} loading />;
  }
  if (status.isError) {
    return (
      <Banner
        type="danger"
        description={describe(status.error)}
        closeIcon={null}
      />
    );
  }
  const data = status.data!;
  const used = Math.max(0, data.total - data.free);
  const ratio = data.total > 0 ? used / data.total : 0;
  return (
    <div className={styles.panel}>
      {data.low_space ? (
        <Banner
          type="warning"
          closeIcon={null}
          description="磁盘可用空间低于 1 GiB，上传与预览可能失败。请清理空间后再继续写入。"
        />
      ) : null}
      {data.storage_issues > 0 ? (
        <Banner
          type="danger"
          closeIcon={null}
          description={`发现 ${data.storage_issues} 个存储不一致项，需要运行维护检查。`}
        />
      ) : null}
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>磁盘</h2>
        <div className={styles.storageRow}>
          <Progress
            percent={Math.round(ratio * 100)}
            showInfo={false}
            stroke="var(--pc-accent)"
            aria-label="磁盘使用率"
          />
          <span className={styles.storageText}>
            已用 {formatBytes(used)} / 共 {formatBytes(data.total)}
          </span>
        </div>
        <dl className={styles.metaList}>
          <div>
            <dt>可用</dt>
            <dd>{formatBytes(data.free)}</dd>
          </div>
          <div>
            <dt>空间预警</dt>
            <dd>{data.low_space ? "已触发" : "正常"}</dd>
          </div>
        </dl>
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>独立副本</h2>
        {session?.role === "admin" ? (
          <BackupCard backup={data.backup} />
        ) : (
          <p className={styles.muted}>
            仅管理员可以查看服务器的独立副本校验记录。
          </p>
        )}
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>手机备份批次</h2>
        <p className={styles.sectionHint}>
          这里显示已发布批次的声明状态，不代表手机已完成全库备份。
        </p>
        <ScanList scans={data.scans} />
      </section>
    </div>
  );
}

function DevicesTab() {
  const client = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const devices = useQuery({
    queryKey: queryKeys.devices,
    queryFn: accounts.listDevices,
    staleTime: 30_000,
  });
  if (devices.isPending) {
    return <Skeleton placeholder={<Skeleton.Paragraph rows={4} />} loading />;
  }
  if (devices.isError) {
    return (
      <Banner
        type="danger"
        description={describe(devices.error)}
        closeIcon={null}
      />
    );
  }
  const items = devices.data.items;
  return (
    <div className={styles.panel}>
      <p className={styles.sectionHint}>
        设备使用独立令牌访问备份接口。撤销后设备需要重新登录才能继续同步。
      </p>
      {items.length === 0 ? (
        <Empty
          title="还没有登记设备"
          description="iPhone 首次登录时会出现在这里。"
        />
      ) : (
        <div className={styles.rows}>
          {items.map((device) => (
            <div key={device.device_id} className={styles.row}>
              <div className={styles.rowMain}>
                <span className={styles.rowTitle}>
                  {device.label || "未命名设备"}
                </span>
                <span className={styles.rowSub}>{device.device_id}</span>
              </div>
              <Button
                size="small"
                loading={busy === device.device_id}
                onClick={() => {
                  Modal.confirm({
                    title: `撤销「${device.label || "该设备"}」？`,
                    content:
                      "该设备的下一次请求会被拒绝，需要重新登录并分配新的来源。",
                    okText: "撤销",
                    okButtonProps: { type: "danger" },
                    onOk: async () => {
                      setBusy(device.device_id);
                      try {
                        await accounts.revokeDevice(device.device_id);
                        Toast.success("已撤销");
                        await client.invalidateQueries({
                          queryKey: queryKeys.devices,
                        });
                      } catch (cause) {
                        Toast.error(describe(cause));
                      } finally {
                        setBusy(null);
                      }
                    },
                  });
                }}
              >
                撤销
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function UserRowView({
  user,
  onChanged,
}: {
  user: UserRow;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  const patch = async (body: { enabled?: boolean; password?: string }) => {
    setBusy(true);
    setError("");
    try {
      await accounts.patchUser(user.id, body);
      Toast.success(
        body.password
          ? "密码已重置"
          : body.enabled
            ? "账号已启用"
            : "账号已停用",
      );
      onChanged();
      setResetting(false);
      setPassword("");
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.row}>
      <div className={styles.rowMain}>
        <span className={styles.rowTitle}>
          {user.username}
          {user.role === "admin" ? (
            <span className={styles.badge}>管理员</span>
          ) : null}
        </span>
        <span className={styles.rowSub}>
          {user.enabled ? "已启用" : "已停用"}
        </span>
      </div>
      <div className={styles.rowActions}>
        {user.role !== "admin" ? (
          <Switch
            checked={user.enabled}
            disabled={busy}
            onChange={(checked) => void patch({ enabled: checked })}
            aria-label={user.enabled ? "停用账号" : "启用账号"}
          />
        ) : null}
        {user.role !== "admin" ? (
          <Button
            size="small"
            disabled={busy}
            onClick={() => setResetting(true)}
          >
            重置密码
          </Button>
        ) : null}
      </div>
      <Modal
        visible={resetting}
        title={`重置「${user.username}」的密码`}
        onCancel={() => {
          setResetting(false);
          setError("");
        }}
        width={400}
        footer={
          <div className={styles.modalFooter}>
            <Button onClick={() => setResetting(false)}>取消</Button>
            <Button
              theme="solid"
              type="primary"
              loading={busy}
              disabled={[...password].length < 12}
              onClick={() => void patch({ password })}
            >
              重置
            </Button>
          </div>
        }
      >
        <Field
          label="新密码"
          hint="12–256 个字符。重置会撤销该账号的全部会话。"
        >
          <Input
            mode="password"
            aria-label="新密码"
            value={password}
            onChange={setPassword}
          />
        </Field>
        {error ? <p className={styles.error}>{error}</p> : null}
      </Modal>
    </div>
  );
}

function UsersTab() {
  const client = useQueryClient();
  const session = useSession().data;
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);

  const users = useQuery({
    queryKey: queryKeys.users,
    queryFn: accounts.listUsers,
    enabled: session?.role === "admin",
    staleTime: 20_000,
  });

  if (session?.role !== "admin") {
    return (
      <Empty title="仅管理员可用" description="当前账号没有用户管理权限。" />
    );
  }
  if (users.isPending) {
    return <Skeleton placeholder={<Skeleton.Paragraph rows={4} />} loading />;
  }
  if (users.isError) {
    return (
      <Banner
        type="danger"
        description={describe(users.error)}
        closeIcon={null}
      />
    );
  }

  const create = async () => {
    setError("");
    if (!username.trim()) {
      setError("请输入用户名");
      return;
    }
    if ([...password].length < 12) {
      setError("初始密码至少 12 个字符");
      return;
    }
    setBusy(true);
    try {
      await accounts.createUser(username.trim(), password);
      Toast.success("用户已创建");
      setUsername("");
      setPassword("");
      setCreating(false);
      await client.invalidateQueries({ queryKey: queryKeys.users });
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.panel}>
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>添加用户</h2>
        <p className={styles.sectionHint}>
          账户由管理员分配，没有公开注册。新用户首次登录后可修改自己的密码。
        </p>
        <Button
          icon={<IconUserAdd aria-hidden />}
          onClick={() => setCreating(true)}
        >
          添加用户
        </Button>
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>全部用户</h2>
        <div className={styles.rows}>
          {users.data.items.map((user) => (
            <UserRowView
              key={user.id}
              user={user}
              onChanged={() => {
                void client.invalidateQueries({ queryKey: queryKeys.users });
              }}
            />
          ))}
        </div>
      </section>
      <Modal
        visible={creating}
        title="分配新用户"
        onCancel={() => {
          setCreating(false);
          setError("");
        }}
        width="min(456px, 94vw)"
        footer={
          <div className={styles.modalFooter}>
            <Button onClick={() => setCreating(false)}>取消</Button>
            <Button
              theme="solid"
              type="primary"
              loading={busy}
              disabled={!username.trim() || [...password].length < 12}
              onClick={() => void create()}
            >
              创建用户
            </Button>
          </div>
        }
      >
        <p className={styles.sectionHint}>
          账户由管理员分配，没有公开注册。初始密码至少 12 个字符。
        </p>
        <div className={styles.form}>
          <Field label="用户名">
            <Input
              value={username}
              aria-label="用户名"
              placeholder="用户名"
              onChange={setUsername}
            />
          </Field>
          <Field label="初始密码">
            <Input
              mode="password"
              aria-label="初始密码"
              value={password}
              autoComplete="new-password"
              onChange={setPassword}
            />
          </Field>
          {error ? <p className={styles.error}>{error}</p> : null}
        </div>
      </Modal>
    </div>
  );
}

export function SettingsPage() {
  const { tab } = useParams<{ tab?: string }>();
  const navigate = useNavigate();
  const session = useSession().data;
  const active = (TABS.find((item) => item.key === tab)?.key ??
    "account") as TabKey;
  const visible = TABS.filter(
    (item) => !item.adminOnly || session?.role === "admin",
  );

  return (
    <div className={styles.page}>
      <PageHeader
        className={styles.heading}
        left={
          <div className={styles.titleBlock}>
            <h1 className={styles.title}>设置</h1>
          </div>
        }
        actions={
          <Button
            theme="borderless"
            icon={<IconRefresh aria-hidden />}
            aria-label="刷新"
            title="刷新"
            onClick={() => window.location.reload()}
          />
        }
      />
      <div className={styles.body}>
        <div className={styles.settingsLayout}>
          <nav className={styles.settingsNav} aria-label="设置分类">
            <div className={styles.navLabel}>偏好设置</div>
            {visible.slice(0, 2).map((item) => (
              <button
                type="button"
                key={item.key}
                className={styles.navItem}
                aria-current={active === item.key ? "page" : undefined}
                data-active={active === item.key}
                onClick={() => navigate(`/settings/${item.key}`)}
              >
                {item.label}
              </button>
            ))}
            <div className={styles.navLabel}>云端与安全</div>
            {visible.slice(2).map((item) => (
              <button
                type="button"
                key={item.key}
                className={styles.navItem}
                aria-current={active === item.key ? "page" : undefined}
                data-active={active === item.key}
                onClick={() => navigate(`/settings/${item.key}`)}
              >
                {item.label}
              </button>
            ))}
          </nav>
          <div className={styles.settingsContent}>
            <div className={styles.contentHeading}>
              <h2>{TABS.find((item) => item.key === active)?.label}</h2>
              <p>
                {active === "account"
                  ? "账号资料和登录安全"
                  : active === "appearance"
                    ? "调整界面显示与浏览偏好"
                    : active === "storage"
                      ? "服务器容量和备份状态"
                      : active === "devices"
                        ? "管理连接到 PrivateCloud 的设备"
                        : "管理此私人云中的用户账号"}
              </p>
            </div>
            {active === "account" ? <AccountTab /> : null}
            {active === "appearance" ? <AppearanceTab /> : null}
            {active === "storage" ? <StorageTab /> : null}
            {active === "devices" ? <DevicesTab /> : null}
            {active === "users" ? <UsersTab /> : null}
          </div>
        </div>
      </div>
    </div>
  );
}
