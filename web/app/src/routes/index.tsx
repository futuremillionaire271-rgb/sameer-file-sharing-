import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";

import { Room } from "../components/Room";

export const Route = createFileRoute("/")({
  head: () => ({
    links: [{ rel: "canonical", href: "https://qrbeam-transfer.higgsfield.app/" }],
  }),
  component: Home,
});

const STORE_KEY = "qrbeam.code";

function Home() {
  const [code, setCode] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const open = useCallback(async (fresh: boolean) => {
    setFailed(false);
    try {
      // Reuse the code across a refresh so a phone that already scanned keeps
      // working; only an explicit reset asks for a new one.
      if (!fresh) {
        const saved = window.sessionStorage.getItem(STORE_KEY);
        if (saved) {
          const check = await fetch(`/api/room/${saved}/files`, { cache: "no-store" });
          if (check.ok) {
            setCode(saved);
            return;
          }
        }
      }
      const response = await fetch("/api/room", { method: "POST" });
      if (!response.ok) throw new Error("could not open a transfer");
      const data = (await response.json()) as { code: string };
      window.sessionStorage.setItem(STORE_KEY, data.code);
      setCode(data.code);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void open(false);
  }, [open]);

  if (failed) {
    return (
      <div className="beam">
        <div className="beam-wrap">
          <div className="panel">
            <p className="panel-title">Could not start a transfer</p>
            <p className="code-hint">Check your connection and try again.</p>
            <button className="act-send" type="button" onClick={() => void open(true)}>
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!code) {
    return (
      <div className="beam">
        <div className="beam-wrap">
          <div className="beam-top">
            <div className="beam-mark">
              <span className="dot" />
              qrbeam
            </div>
          </div>
          <div className="panel">
            <p className="panel-title">Opening a transfer</p>
            <div className="qr-plate">
              <div className="qr-skeleton" aria-hidden="true" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return <Room code={code} role="host" onReset={() => void open(true)} />;
}
