/**
 * Server-only room and file bookkeeping. A room is a short-lived pairing
 * between two devices; the code in the QR is the only thing that grants access
 * to it, so it is generated with real randomness and expires on its own.
 */
import { bindings } from "./bindings.server";

// No 0/O/1/I — these get read off a screen and typed by hand.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;

export const ROOM_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;
export const SIMPLE_UPLOAD_LIMIT = 8 * 1024 * 1024;

export type FileRow = {
  id: string;
  name: string;
  size: number;
  content_type: string | null;
  sender: string;
  created_at: number;
};

export function db() {
  const { DB } = bindings();
  if (!DB) throw new Error("database binding is not available");
  return DB;
}

export function storage() {
  const { STORAGE } = bindings();
  if (!STORAGE) throw new Error("storage binding is not available");
  return STORAGE;
}

function randomCode() {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let code = "";
  for (const byte of bytes) code += ALPHABET[byte % ALPHABET.length];
  return code;
}

/** A code is only ever accepted in this shape, so it is safe to interpolate. */
export function normalizeCode(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (code.length !== CODE_LENGTH) return null;
  for (const character of code) if (!ALPHABET.includes(character)) return null;
  return code;
}

export async function createRoom(): Promise<string> {
  const now = Date.now();
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomCode();
    const existing = await db().prepare("SELECT code FROM rooms WHERE code = ?").bind(code).first();
    if (existing) continue;
    await db()
      .prepare("INSERT INTO rooms (code, created_at, expires_at) VALUES (?, ?, ?)")
      .bind(code, now, now + ROOM_TTL_MS)
      .run();
    return code;
  }
  throw new Error("could not allocate a room code");
}

export async function roomIsOpen(code: string): Promise<boolean> {
  const row = await db()
    .prepare("SELECT expires_at FROM rooms WHERE code = ?")
    .bind(code)
    .first<{ expires_at: number }>();
  return Boolean(row && row.expires_at > Date.now());
}

export async function listFiles(code: string): Promise<FileRow[]> {
  const { results } = await db()
    .prepare(
      `SELECT id, name, size, content_type, sender, created_at
         FROM files
        WHERE room_code = ? AND status = 'ready' AND expires_at > ?
        ORDER BY created_at ASC`,
    )
    .bind(code, Date.now())
    .all<FileRow>();
  return results ?? [];
}

export function objectKey(code: string, id: string) {
  return `rooms/${code}/${id}`;
}

/**
 * Remove a small batch of expired files. Called opportunistically when a room
 * is created so the bucket stays tidy without a scheduled job.
 */
export async function sweepExpired(limit = 25): Promise<void> {
  const now = Date.now();
  const { results } = await db()
    .prepare("SELECT id, object_key FROM files WHERE expires_at < ? LIMIT ?")
    .bind(now, limit)
    .all<{ id: string; object_key: string }>();

  for (const row of results ?? []) {
    try {
      await storage().delete(row.object_key);
    } catch {
      // A missing object is fine — the row still goes.
    }
    await db().prepare("DELETE FROM files WHERE id = ?").bind(row.id).run();
  }

  await db().prepare("DELETE FROM rooms WHERE expires_at < ?").bind(now).run();
}

/** RFC 5987 so non-ASCII names survive the download. */
export function contentDisposition(name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export function safeName(raw: unknown): string {
  const value = typeof raw === "string" ? raw : "";
  const base = value.replace(/\\/g, "/").split("/").pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\x00-\x1f\x7f]/g, "").replace(/^\.+/, "").trim();
  return (cleaned || "file").slice(0, 200);
}

export function json(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}
