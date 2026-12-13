import { useEffect, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { LocaleProvider } from "@douyinfe/semi-ui";
import zhCN from "@douyinfe/semi-ui/lib/es/locale/source/zh_CN";
import { queryClient } from "./query";
import { expiredSession } from "@/features/auth/session";
import { usePrefs } from "@/stores/prefs";

/** 把偏好里的主题映射到 Semi 的 body 主题属性，并跟随系统变化。 */
function ThemeSync() {
  const theme = usePrefs((state) => state.theme);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && media.matches);
      document.body.setAttribute("theme-mode", dark ? "dark" : "light");
      document.documentElement.dataset.theme = dark ? "dark" : "light";
    };
    apply();
    if (theme !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [theme]);

  return null;
}

/** 任意请求遇到 401 时集中清空缓存，由路由守卫送回登录页。 */
function SessionExpiry() {
  useEffect(() => {
    const handler = () => expiredSession(queryClient);
    window.addEventListener("pc:session-expired", handler);
    return () => window.removeEventListener("pc:session-expired", handler);
  }, []);
  return null;
}

export function Providers({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      {/* 日期选择、分页等内置文案使用简体中文。 */}
      <LocaleProvider locale={zhCN}>
        <ThemeSync />
        <SessionExpiry />
        {children}
      </LocaleProvider>
    </QueryClientProvider>
  );
}
