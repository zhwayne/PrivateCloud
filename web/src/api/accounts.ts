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

export function currentSession(): Promise<Session> {
  return api<Session>("/sessions/current");
}

export function login(username: string, password: string): Promise<Session> {
  return api<Session>("/sessions", {
    method: "POST",
    body: { username, password },
  });
}

export function setupAdmin(password: string) {
  return api("/setup", { method: "POST", body: { password } });
}

export function logout() {
  return api("/sessions/current", { method: "DELETE" });
}

export function serverStatus(): Promise<ServerStatus> {
  return api<ServerStatus>("/status", { retry: true });
}

export function changePassword(current: string, next: string) {
  return api("/account/password", {
    method: "PUT",
    body: { current_password: current, password: next },
  });
}

export function listUsers(): Promise<{ items: UserRow[] }> {
  return api("/admin/users");
}

export function createUser(username: string, password: string) {
  return api("/admin/users", {
    method: "POST",
    body: { username, password },
    headers: { "Idempotency-Key": newIdempotencyKey() },
  });
}

export function patchUser(
  id: string,
  body: { enabled?: boolean; password?: string },
) {
  return api("/admin/users/" + id, { method: "PATCH", body });
}

export function listDevices(): Promise<{ items: DeviceRow[] }> {
  return api("/device-sessions");
}

export function revokeDevice(id: string) {
  return api("/device-sessions/" + id, { method: "DELETE" });
}
