// Removes the Quanta imports from the scaffold root (websites must not use
// Quanta) and wires this site's own stylesheet in.
const fs = require("fs");
const path = "src/routes/__root.tsx";
let s = fs.readFileSync(path, "utf8");
const before = s;

// Idempotent: the repo may already carry a previous run of this patch.
if (s.includes("beam.css?url")) {
  console.log("root shell already patched, skipping");
  process.exit(0);
}

s = s.replace('import { button } from "@higgsfield/quanta/button";\n', "");
s = s.replace('import { NotFound } from "@higgsfield/quanta/not-found";\n', "");

s = s.replace(
  'import appCss from "../styles.css?url";',
  'import appCss from "../styles.css?url";\nimport beamCss from "../beam.css?url";',
);

s = s.replace(
  '      { rel: "stylesheet", href: appCss },',
  '      { rel: "stylesheet", href: appCss },\n      { rel: "stylesheet", href: beamCss },',
);

// Replace the two components that depended on Quanta with the site's own.
const notFoundStart = s.indexOf("function NotFoundComponent()");
const errorEnd = s.indexOf("export const Route = createRootRouteWithContext");
if (notFoundStart === -1 || errorEnd === -1) throw new Error("root shell shape changed");

s =
  s.slice(0, notFoundStart) +
  `function NotFoundComponent() {
  return (
    <div className="beam">
      <div className="beam-wrap">
        <div className="panel">
          <p className="panel-title">Nothing here</p>
          <p className="code-hint">
            This link is wrong or the transfer it pointed at has already closed.
          </p>
          <a className="act-send" href="/" style={{ textAlign: "center", textDecoration: "none" }}>
            Start a transfer
          </a>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: { error: Error; reset: () => void }) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportHiggsfieldError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <div className="beam">
      <div className="beam-wrap">
        <div className="panel">
          <p className="panel-title">This page did not load</p>
          <p className="code-hint">Something went wrong on our side. Try again.</p>
          <button
            className="act-send"
            type="button"
            onClick={() => {
              router.invalidate();
              reset();
            }}
          >
            Try again
          </button>
          <a className="act-reset" href="/" style={{ display: "block", textAlign: "center", textDecoration: "none" }}>
            Start over
          </a>
        </div>
      </div>
    </div>
  );
}

` +
  s.slice(errorEnd);

// The site paints its own ground; drop the Quanta body classes.
s = s.replace(
  '<body className="bg-q-background-primary text-q-text-primary">',
  "<body>",
);

if (s === before) throw new Error("no changes applied");
fs.writeFileSync(path, s);

const leftover = s.match(/@higgsfield\/quanta/g);
console.log("quanta references remaining in __root.tsx:", leftover ? leftover.length : 0);
