import { createFileRoute } from "@tanstack/react-router";

import { Room } from "../components/Room";

export const Route = createFileRoute("/r/$code")({
  head: () => ({
    meta: [
      { title: "Send files — qrbeam" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: Joined,
});

function Joined() {
  const { code } = Route.useParams();
  const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return <Room code={normalized} role="guest" />;
}
