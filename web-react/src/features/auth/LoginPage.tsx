import { CloudMark } from "@/components/layout/CloudMark";
import { useState } from "react";
import { Button, Input } from "@douyinfe/semi-ui";
import { IconLock, IconUser } from "@douyinfe/semi-icons";
import { describe } from "@/api/client";
import { useLogin } from "./session";
import styles from "./AuthPage.module.css";
import { useDocumentTitle } from "@/lib/useDocumentTitle";

export function LoginPage() {
  useDocumentTitle("登录");
  const login = useLogin();
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!username.trim() || !password) {
      setError("请输入用户名和密码");
      return;
    }
    setError("");
    login.mutate(
      { username: username.trim(), password },
      {
        onError: (cause) => setError(describe(cause)),
      },
    );
  };

  return (
    <div className={styles.page}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <span className={styles.mark} aria-hidden><CloudMark /></span>
          <span className={styles.brandName}>PrivateCloud</span>
        </div>
        <h1 className={styles.title}>登录</h1>
        <p className={styles.subtitle}>访问你的文件与照片。</p>

        <form className={styles.form} onSubmit={submit}>
          <label className={styles.field}>
            <span className={styles.label}>用户名</span>
            <Input
              size="large"
              prefix={<IconUser aria-hidden />}
              value={username}
              autoComplete="username"
              autoFocus
              onChange={setUsername}
              aria-label="用户名"
            />
          </label>
          <label className={styles.field}>
            <span className={styles.label}>密码</span>
            <Input
              size="large"
              mode="password"
              prefix={<IconLock aria-hidden />}
              value={password}
              autoComplete="current-password"
              onChange={setPassword}
              aria-label="密码"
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
              loading={login.isPending}
              block
            >
              登录
            </Button>
          </div>
        </form>

        <p className={styles.hint}>
          账号由管理员在服务器上分配，没有公开注册。忘记密码请联系管理员重置。
        </p>
      </div>
    </div>
  );
}
