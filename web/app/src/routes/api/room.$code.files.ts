import { createFileRoute } from "@tanstack/react-router";

import { json, listFiles, normalizeCode, roomIsOpen } from "../../lib/room.server";

export const Route = createFileRoute("/api/room/$code/files")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const segments = new URL(request.url).pathname.split("/");
        const code = normalizeCode(segments[segments.length - 2]);
        if (!code) return json({ error: "bad_code" }, 400);
        if (!(await roomIsOpen(code))) return json({ error: "expired" }, 404);
        return json({ files: await listFiles(code) });
      },
    },
  },
});
