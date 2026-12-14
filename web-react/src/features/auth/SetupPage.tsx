import { CloudMark } from "@/components/layout/CloudMark";
import { useState } from "react";
import { Button, Input } from "@douyinfe/semi-ui";
import { IconLock } from "@douyinfe/semi-icons";
import { describe } from "@/api/client";
import { useSetupAdmin } from "./session";
import styles from "./AuthPage.module.css";
import { useDocumentTitle } from "@/lib/useDocumentTitle";

const MIN_LENGTH = 12;
const MAX_LENGTH = 256;

export function SetupPage() {
  useDocumentTitle("创建管理员");
  const setup = useSetupAdmin();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const length = [...password].length;
    if (length < MIN_LENGTH || length > MAX_LENGTH) {
      setError(`密码需要 ${MIN_LENGTH}–${MAX_LENGTH} 个字符`);
      return;
    }
    if (!password.trim()) {
      setError("密码不能全部是空格");
      return;
    }
    if (password !== confirm) {
      setError("两次输入的密码不一致");
      return;
    }
    setError("");
    setup.mutate(password, {
      onError: (cause) => setError(describe(cause)),
    });
  };

  return (
    <div className={styles.page}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.mark} aria-hidden><CloudMark /></span>
          <span className={styles.brandName}>PrivateCloud</span>
        </div>
        <h1 className={styles.title}>设置管理员密码</h1>
        <p className={styles.subtitle}>
          这是这台服务器上的第一个账号，用于管理用户与数据。
        </p>

        <form className={styles.form} onSubmit={submit}>
          <label className={styles.field}>
            <span className={styles.label}>密码</span>
            <Input
              size="large"
              mode="password"
              prefix={<IconLock aria-hidden />}
              value={password}
              autoComplete="new-password"
              autoFocus
              onChange={setPassword}
              aria-label="密码"
            />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>确认密码</span>
            <Input
              size="large"
              mode="password"
              prefix={<IconLock aria-hidden />}
              value={confirm}
              autoComplete="new-password"
              onChange={setConfirm}
              aria-label="确认密码"
            />
          </label>
          {error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
          <div className={styles.actions}>
            <Button
              theme="solid"
              type="primary"
              size="large"
              htmlType="submit"
              loading={setup.isPending}
              block
            >
              创建管理员
            </Button>
          </div>
        </form>

        <p className={styles.hint}>
          密码至少 {MIN_LENGTH} 个字符。设置完成后用它登录，之后可在账号设置中修改。
        </p>
      </div>
    </div>
  );
}
