import { api, newIdempotencyKey } from "./client";
import type { UploadSession } from "./types";

/**
 * 分块上传协议。
 * 保留现有服务端语义（偏移、逐块校验、幂等键、冲突改目标），
 * 不引入 tus：换成 tus 需要重写服务端并破坏 iPhone 客户端已验证的恢复路径。
 */

export function listUploads(): Promise<{ items: UploadSession[] }> {
  return api("/uploads");
}

export function getUpload(id: string): Promise<UploadSession> {
  return api<UploadSession>("/uploads/" + id);
}

export function createUpload(
  body: { parent_id: string; name: string; size: number; sha256: string },
  key: string,
): Promise<UploadSession> {
  return api<UploadSession>("/uploads", {
    method: "POST",
    body,
    headers: { "Idempotency-Key": key },
  });
}

export function createAssetUpload(
  body: { name: string; size: number; kind: "photo" | "video"; sha256: string },
  key: string,
): Promise<UploadSession> {
  return api<UploadSession>("/asset-uploads", {
    method: "POST",
    body,
    headers: { "Idempotency-Key": key },
  });
}

export function appendChunk(
  id: string,
  offset: number,
  chunk: Blob,
  checksum: string,
  signal: AbortSignal,
) {
  return api("/uploads/" + id, {
    method: "PATCH",
    body: chunk,
    headers: { "Upload-Offset": String(offset), "Upload-Checksum": checksum },
    signal,
  });
}

export function completeUpload(
  id: string,
  sha256: string,
  key: string,
): Promise<UploadSession> {
  return api<UploadSession>("/uploads/" + id + "/complete", {
    method: "POST",
    body: { sha256 },
    headers: { "Idempotency-Key": key },
  });
}

export function retargetUpload(id: string, parent: string, name: string) {
  return api("/uploads/" + id + "/retarget", {
    method: "POST",
    body: { parent_id: parent, name },
  });
}

export function cancelUpload(id: string) {
  return api("/uploads/" + id, { method: "DELETE" });
}

export { newIdempotencyKey };
