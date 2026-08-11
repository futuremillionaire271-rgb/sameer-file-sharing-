import { createFileRoute } from "@tanstack/react-router";

import { contentDisposition, db, json, storage } from "../../lib/room.server";

export const Route = createFileRoute("/api/file/$id")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const id = new URL(request.url).pathname.split("/").pop() ?? "";
        if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "bad_id" }, 400);

        const row = await db()
          .prepare(
            `SELECT name, content_type, object_key, size
               FROM files
              WHERE id = ? AND status = 'ready' AND expires_at > ?`,
          )
          .bind(id, Date.now())
          .first<{ name: string; content_type: string | null; object_key: string; size: number }>();

        if (!row) return json({ error: "not_found" }, 404);

        const object = await storage().get(row.object_key);
        if (!object) return json({ error: "not_found" }, 404);

        return new Response(object.body as unknown as ReadableStream, {
          headers: {
            "Content-Type": row.content_type ?? "application/octet-stream",
            "Content-Disposition": contentDisposition(row.name),
            "Content-Length": String(row.size),
            "Cache-Control": "no-store",
          },
        });
      },
    },
  },
});
