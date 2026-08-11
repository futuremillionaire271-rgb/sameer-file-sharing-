import { createFileRoute } from "@tanstack/react-router";

import { db, json, storage } from "../../lib/room.server";

export const Route = createFileRoute("/api/upload/complete")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const input = (await request.json()) as {
          id?: string;
          key?: string;
          uploadId?: string;
          parts?: Array<{ partNumber: number; etag: string }>;
        };

        if (!input.id || !input.key || !input.uploadId || !Array.isArray(input.parts)) {
          return json({ error: "bad_request" }, 400);
        }

        const upload = storage().resumeMultipartUpload(input.key, input.uploadId);
        await upload.complete(
          input.parts.map((part) => ({ partNumber: part.partNumber, etag: part.etag })),
        );

        // Only now does the file become visible to the other device.
        await db()
          .prepare("UPDATE files SET status = 'ready' WHERE id = ? AND object_key = ?")
          .bind(input.id, input.key)
          .run();

        return json({ id: input.id });
      },
    },
  },
});
