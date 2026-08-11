import { createFileRoute } from "@tanstack/react-router";

import { createRoom, json, sweepExpired } from "../../lib/room.server";

export const Route = createFileRoute("/api/room")({
  server: {
    handlers: {
      POST: async () => {
        // Tidy a small batch of expired transfers while we are here, so the
        // bucket never needs a scheduled cleanup job.
        try {
          await sweepExpired();
        } catch {
          // Cleanup is best effort and must never block a new transfer.
        }
        const code = await createRoom();
        return json({ code });
      },
    },
  },
});
