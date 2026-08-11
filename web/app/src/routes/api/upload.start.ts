import { createFileRoute } from "@tanstack/react-router";

import {
  MAX_FILE_BYTES,
  ROOM_TTL_MS,
  contentDisposition,
  db,
  json,
  normalizeCode,
  objectKey,
  roomIsOpen,
  safeName,
  storage,
} from "../../lib/room.server";

/** Opens an R2 multipart upload so large files stream up in chunks. */
export const Route = createFileRoute("/api/upload/start")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const input = (await request.json()) as Record<string, unknown>;
        const code = normalizeCode(typeof input.code === "string" ? input.code : null);
        if (!code) return json({ error: "bad_code" }, 400);
        if (!(await roomIsOpen(code))) return json({ error: "expired" }, 404);

        const size = Number(input.size);
        if (!Number.isFinite(size) || size < 0 || size > MAX_FILE_BYTES) {
          return json({ error: "bad_size" }, 400);
        }

        const name = safeName(input.name);
        const contentType =
          typeof input.type === "string" && input.type ? input.type : "application/octet-stream";
        const sender = input.sender === "host" ? "host" : "guest";
        const id = crypto.randomUUID();
        const key = objectKey(code, id);
        const now = Date.now();

        const upload = await storage().createMultipartUpload(key, {
          httpMetadata: { contentType, contentDisposition: contentDisposition(name) },
        });

        await db()
          .prepare(
            `INSERT INTO files
               (id, room_code, name, size, content_type, object_key, sender, status, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
          )
          .bind(id, code, name, size, contentType, key, sender, now, now + ROOM_TTL_MS)
          .run();

        return json({ id, key, uploadId: upload.uploadId });
      },
    },
  },
});
