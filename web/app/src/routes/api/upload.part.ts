import { createFileRoute } from "@tanstack/react-router";

import { json, storage } from "../../lib/room.server";

export const Route = createFileRoute("/api/upload/part")({
  server: {
    handlers: {
      PUT: async ({ request }) => {
        const url = new URL(request.url);
        const key = url.searchParams.get("key");
        const uploadId = url.searchParams.get("uploadId");
        const partNumber = Number(url.searchParams.get("part"));

        if (!key || !uploadId || !Number.isInteger(partNumber) || partNumber < 1) {
          return json({ error: "bad_part" }, 400);
        }

        const upload = storage().resumeMultipartUpload(key, uploadId);
        const part = await upload.uploadPart(partNumber, await request.arrayBuffer());
        return json({ partNumber: part.partNumber, etag: part.etag });
      },
    },
  },
});
