import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { qrPath } from "../lib/qr";

const SIMPLE_LIMIT = 8 * 1024 * 1024;
const CHUNK = 8 * 1024 * 1024;
const POLL_MS = 2000;

export type RemoteFile = {
  id: string;
  name: string;
  size: number;
  content_type: string | null;
  sender: string;
  created_at: number;
};

type Outgoing = {
  key: string;
  name: string;
  size: number;
  progress: number;
  state: "sending" | "sent" | "failed";
};

export function formatSize(bytes: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** XHR rather than fetch: it is the only way to get upload progress events. */
function send(
  method: string,
  url: string,
  body: Blob | string | null,
  onProgress?: (fraction: number) => void,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open(method, url);
    if (typeof body === "string") request.setRequestHeader("content-type", "application/json");
    if (onProgress) {
      request.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress(event.loaded / event.total);
      };
    }
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        try {
          resolve(request.responseText ? JSON.parse(request.responseText) : {});
        } catch {
          resolve({});
        }
      } else {
        reject(new Error(`${method} ${url} failed with ${request.status}`));
      }
    };
    request.onerror = () => reject(new Error("network error"));
    request.send(body);
  });
}

async function upload(
  file: File,
  code: string,
  role: "host" | "guest",
  onProgress: (fraction: number) => void,
) {
  const query =
    `code=${encodeURIComponent(code)}` +
    `&name=${encodeURIComponent(file.name)}` +
    `&type=${encodeURIComponent(file.type || "application/octet-stream")}` +
    `&sender=${role}`;

  if (file.size <= SIMPLE_LIMIT) {
    await send("POST", `/api/upload/simple?${query}`, file, onProgress);
    return;
  }

  // Larger files go up in parts so no single request has to carry them.
  const started = (await send(
    "POST",
    "/api/upload/start",
    JSON.stringify({ code, name: file.name, size: file.size, type: file.type, sender: role }),
  )) as { id: string; key: string; uploadId: string };

  const parts: Array<{ partNumber: number; etag: string }> = [];
  let uploaded = 0;
  let partNumber = 1;

  for (let offset = 0; offset < file.size; offset += CHUNK) {
    const slice = file.slice(offset, Math.min(offset + CHUNK, file.size));
    const base = uploaded;
    const result = (await send(
      "PUT",
      `/api/upload/part?key=${encodeURIComponent(started.key)}` +
        `&uploadId=${encodeURIComponent(started.uploadId)}&part=${partNumber}`,
      slice,
      (fraction) => onProgress((base + slice.size * fraction) / file.size),
    )) as { partNumber: number; etag: string };

    parts.push({ partNumber: result.partNumber, etag: result.etag });
    uploaded += slice.size;
    partNumber++;
    onProgress(uploaded / file.size);
  }

  await send(
    "POST",
    "/api/upload/complete",
    JSON.stringify({ id: started.id, key: started.key, uploadId: started.uploadId, parts }),
  );
}

export function Room({
  code,
  role,
  onReset,
}: {
  code: string;
  role: "host" | "guest";
  onReset?: () => void;
}) {
  const [files, setFiles] = useState<RemoteFile[]>([]);
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const [origin, setOrigin] = useState("");
  const [dragging, setDragging] = useState(false);
  const [expired, setExpired] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  // window is only ever read after mount — the first paint is server rendered.
  useEffect(() => setOrigin(window.location.origin), []);

  const shareUrl = origin ? `${origin}/r/${code}` : "";

  const qr = useMemo(() => (shareUrl ? qrPath(shareUrl) : null), [shareUrl]);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`/api/room/${code}/files`, { cache: "no-store" });
      if (response.status === 404) {
        setExpired(true);
        return;
      }
      const data = (await response.json()) as { files?: RemoteFile[] };
      setFiles(data.files ?? []);
      setExpired(false);
    } catch {
      // A dropped poll is not worth surfacing; the next tick retries.
    }
  }, [code]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refresh();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const queue = useCallback(
    (list: FileList | File[]) => {
      const chosen = Array.from(list);
      if (chosen.length === 0) return;

      for (const file of chosen) {
        const key = `${file.name}-${file.size}-${Date.now()}-${Math.random()}`;
        setOutgoing((current) => [
          ...current,
          { key, name: file.name, size: file.size, progress: 0, state: "sending" },
        ]);

        void upload(file, code, role, (fraction) => {
          setOutgoing((current) =>
            current.map((item) => (item.key === key ? { ...item, progress: fraction } : item)),
          );
        })
          .then(() => {
            setOutgoing((current) =>
              current.map((item) =>
                item.key === key ? { ...item, progress: 1, state: "sent" } : item,
              ),
            );
            void refresh();
          })
          .catch(() => {
            setOutgoing((current) =>
              current.map((item) => (item.key === key ? { ...item, state: "failed" } : item)),
            );
          });
      }
    },
    [code, role, refresh],
  );

  const mine = new Set(outgoing.filter((item) => item.state === "sent").map((item) => item.name));
  const inbox = files.filter((file) => file.sender !== role || !mine.has(file.name));

  return (
    <div className="beam">
      <div className="beam-wrap">
        <div className="beam-top">
          <div className="beam-mark">
            <span className="dot" />
            qrbeam
          </div>
          <div className="beam-expiry">files clear themselves after 12 hours</div>
        </div>

        {expired ? (
          <div className="panel">
            <p className="panel-title">This transfer has closed</p>
            <p className="code-hint">
              The code expired or was reset on the other device. Open qrbeam again to start a fresh
              one.
            </p>
          </div>
        ) : null}

        <div className="beam-grid">
          <div className="panel">
            <p className="panel-title">{role === "host" ? "Scan from your phone" : "Connected"}</p>

            {role === "host" ? (
              <>
                <div className="qr-plate">
                  {qr ? (
                    <svg viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges"
                      role="img" aria-label={`QR code linking to ${shareUrl}`}>
                      <rect width={qr.size} height={qr.size} fill="#ffffff" />
                      <path d={qr.d} fill="#000000" />
                    </svg>
                  ) : (
                    <div className="qr-skeleton" aria-hidden="true" />
                  )}
                </div>
                <div className="code-row">
                  <p className="code-label">or type this at {origin ? origin.replace(/^https?:\/\//, "") : "this address"}</p>
                  <p className="code">
                    {code.slice(0, 4)}&nbsp;{code.slice(4)}
                  </p>
                </div>
                <p className="code-hint">
                  Point your phone camera at the code. Whatever you send from either device shows up
                  on the other one.
                </p>
              </>
            ) : (
              <>
                <div className="strip">
                  <span className="pulse" />
                  paired with {code.slice(0, 4)} {code.slice(4)}
                </div>
                <p className="code-hint">
                  Pick files below and they land on the other device. Anything sent to you appears in
                  the list.
                </p>
              </>
            )}

            <button className="act-send" type="button" onClick={() => picker.current?.click()}>
              Choose files to send
            </button>
            {role === "host" && onReset ? (
              <button className="act-reset" type="button" onClick={onReset}>
                New code
              </button>
            ) : null}
          </div>

          <div className="panel">
            <p className="panel-title">Transfers</p>

            <div
              className={dragging ? "drop over" : "drop"}
              onClick={() => picker.current?.click()}
              onDragEnter={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                if (event.dataTransfer?.files?.length) queue(event.dataTransfer.files);
              }}
            >
              <strong>Drop files here</strong>
              <span>or tap to pick them</span>
            </div>

            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                if (event.target.files) queue(event.target.files);
                event.target.value = "";
              }}
            />

            {outgoing.length === 0 && inbox.length === 0 ? (
              <div className="empty">Nothing sent yet. Whatever either device sends shows up here.</div>
            ) : null}

            {outgoing.length > 0 ? (
              <div className="queue">
                {outgoing.map((item) => (
                  <div className="item" key={item.key}>
                    <div className="item-grow">
                      <div className="item-name">{item.name}</div>
                      <div className="item-meta">{formatSize(item.size)} · sending</div>
                      <div className="bar">
                        <i
                          className={item.state === "sent" ? "done" : undefined}
                          style={{ width: `${Math.round(item.progress * 100)}%` }}
                        />
                      </div>
                    </div>
                    <div
                      className={
                        item.state === "sent" ? "state ok" : item.state === "failed" ? "state bad" : "state"
                      }
                    >
                      {item.state === "sent"
                        ? "sent"
                        : item.state === "failed"
                          ? "failed"
                          : `${Math.round(item.progress * 100)}%`}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            {inbox.length > 0 ? (
              <div className="queue">
                {inbox.map((file) => (
                  <div className="item" key={file.id}>
                    <div className="item-grow">
                      <div className="item-name">{file.name}</div>
                      <div className="item-meta">
                        {formatSize(file.size)}
                        {file.sender !== role ? <span className="item-from"> · from the other device</span> : null}
                      </div>
                    </div>
                    <a className="act-get" href={`/api/file/${file.id}`} download>
                      Save
                    </a>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>

        <p className="note">
          Files pass through this site so the two devices never need to be on the same network, and
          they are deleted after 12 hours. <b>Anyone holding the code can open the transfer</b> while
          it is live.
        </p>
      </div>
    </div>
  );
}
