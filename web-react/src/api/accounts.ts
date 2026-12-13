import { api, newIdempotencyKey } from "./client";
import type {
  DeviceRow,
  ServerStatus,
  Session,
  SetupState,
  UserRow,
} from "./types";

export function setupState(): Promise<SetupState> {
  return api<SetupState>("/setup");
}

export function setupAdmin(password: string) {
  return api<void>("/setup", { method: "POST", body: { password } });
}

export function currentSession(): Promise<Session> {
  return api<Session>("/sessions/current");
}

export function login(username: string, password: string): Promise<Session> {
  return api<Session>("/sessions", {
    method: "POST",
    body: { username, password },
  });
}

export function logout() {
  return api<void>("/sessions/current", { method: "DELETE" });
}

export function serverStatus(): Promise<ServerStatus> {
  return api<ServerStatus>("/status", { retry: true });
}

export function changePassword(current: string, next: string) {
  return api<void>("/account/password", {
    method: "PUT",
    body: { current_password: current, password: next },
  });
}

export function listUsers(): Promise<{ items: UserRow[] }> {
  return api("/admin/users", { retry: true });
}

export function createUser(username: string, password: string) {
  return api<UserRow>("/admin/users", {
    method: "POST",
    body: { username, password },
    headers: { "Idempotency-Key": newIdempotencyKey() },
  });
}

export function patchUser(
  id: string,
  body: { enabled?: boolean; password?: string },
) {
  return api<UserRow>("/admin/users/" + id, { method: "PATCH", body });
}

export function listDevices(): Promise<{ items: DeviceRow[] }> {
  return api("/device-sessions", { retry: true });
}

export function revokeDevice(id: string) {
  return api<void>("/device-sessions/" + id, { method: "DELETE" });
}
