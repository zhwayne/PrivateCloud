import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useSession, useSetupState } from "@/features/auth/session";
import { BootScreen } from "@/components/layout/BootScreen";

/** 首次启动的空库需要先设置管理员密码。 */
function useBootState() {
  const session = useSession();
  const setup = useSetupState();
  return {
    pending: session.isPending || setup.isPending,
    error: session.error ?? setup.error,
    signedIn: Boolean(session.data),
    setupRequired: Boolean(setup.data?.required),
  };
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const state = useBootState();
  const location = useLocation();
  if (state.pending) return <BootScreen />;
  if (state.error) return <BootScreen error={state.error} />;
  if (state.setupRequired)
    return <Navigate to="/setup" replace state={{ from: location.pathname }} />;
  if (!state.signedIn)
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: location.pathname + location.search }}
      />
    );
  return <>{children}</>;
}

export function RequireGuest({ children }: { children: ReactNode }) {
  const state = useBootState();
  const location = useLocation();
  if (state.pending) return <BootScreen />;
  if (state.error) return <BootScreen error={state.error} />;
  const from = (location.state as { from?: string } | null)?.from;
  if (state.signedIn) return <Navigate to={from || "/files"} replace />;
  return <>{children}</>;
}

export function RequireSetup({ children }: { children: ReactNode }) {
  const state = useBootState();
  if (state.pending) return <BootScreen />;
  if (state.error) return <BootScreen error={state.error} />;
  if (!state.setupRequired) return <Navigate to="/login" replace />;
  return <>{children}</>;
}
