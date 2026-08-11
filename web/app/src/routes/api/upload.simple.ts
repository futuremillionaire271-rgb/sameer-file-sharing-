import { createFileRoute } from "@tanstack/react-router";

import {
  ROOM_TTL_MS,
  SIMPLE_UPLOAD_LIMIT,
  contentDisposition,
  db,
  json,
  normalizeCode,
  objectKey,
  roomIsOpen,
  safeName,
  storage,
} from "../../lib/room.server";

/** Small files go up in one request; anything larger uses the multipart flow. */
export const Route = createFileRoute("/api/upload/simple")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const url = new URL(request.url);
        const code = normalizeCode(url.searchParams.get("code"));
        if (!code) return json({ error: "bad_code" }, 400);
        if (!(await roomIsOpen(code))) return json({ error: "expired" }, 404);

        const body = await request.arrayBuffer();
        if (body.byteLength > SIMPLE_UPLOAD_LIMIT) return json({ error: "too_large" }, 413);

        const name = safeName(url.searchParams.get("name"));
        const contentType = url.searchParams.get("type") || "application/octet-stream";
        const sender = url.searchParams.get("sender") === "host" ? "host" : "guest";
        const id = crypto.randomUUID();
        const key = objectKey(code, id);
        const now = Date.now();

        await storage().put(key, body, {
          httpMetadata: { contentType, contentDisposition: contentDisposition(name) },
        });

        await db()
          .prepare(
            `INSERT INTO files
               (id, room_code, name, size, content_type, object_key, sender, status, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?)`,
          )
          .bind(id, code, name, body.byteLength, contentType, key, sender, now, now + ROOM_TTL_MS)
          .run();

        return json({ id });
      },
    },
  },
});
