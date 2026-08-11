'use strict';

const { formatSize } = require('./files');

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Everything is inlined on purpose: the phone scanning this may have no
// internet at all, only the local network, so a CDN reference would hang.
const STYLE = `
:root {
  --bg: #f4f5f7; --card: #ffffff; --text: #14161a; --muted: #6b7280;
  --line: #e4e6eb; --accent: #2563eb; --accent-text: #ffffff; --ok: #15803d;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0f1115; --card: #181b21; --text: #e8eaed; --muted: #9aa1ab;
    --line: #2a2f38; --accent: #3b82f6; --accent-text: #ffffff; --ok: #4ade80;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0; padding: 20px 16px 56px; background: var(--bg); color: var(--text);
  font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  -webkit-text-size-adjust: 100%;
}
.wrap { max-width: 640px; margin: 0 auto; }
h1 { font-size: 21px; margin: 0 0 4px; letter-spacing: -0.01em; }
.sub { color: var(--muted); font-size: 14px; margin-bottom: 20px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 14px; overflow: hidden; }
.row {
  display: flex; align-items: center; gap: 12px; padding: 13px 15px;
  border-bottom: 1px solid var(--line); text-decoration: none; color: inherit;
}
.row:last-child { border-bottom: 0; }
.row:active { background: var(--bg); }
.grow { flex: 1; min-width: 0; }
.name { word-break: break-word; font-weight: 500; }
.meta { color: var(--muted); font-size: 13px; }
.btn {
  display: block; width: 100%; padding: 15px; margin-top: 16px; border: 0;
  border-radius: 12px; background: var(--accent); color: var(--accent-text);
  font-size: 16px; font-weight: 600; text-align: center; text-decoration: none;
  cursor: pointer; font-family: inherit;
}
.btn:active { opacity: 0.85; }
.btn.ghost { background: transparent; color: var(--accent); border: 1px solid var(--line); }
.drop {
  border: 2px dashed var(--line); border-radius: 14px; padding: 38px 20px;
  text-align: center; color: var(--muted); background: var(--card);
}
.drop.over { border-color: var(--accent); color: var(--accent); }
.bar { height: 5px; border-radius: 3px; background: var(--line); overflow: hidden; margin-top: 7px; }
.bar > i { display: block; height: 100%; width: 0; background: var(--accent); transition: width 0.15s; }
.done .bar > i { background: var(--ok); }
.tag { font-size: 12px; color: var(--muted); white-space: nowrap; }
.done .tag { color: var(--ok); }
.err .tag { color: #dc2626; }
h2 { font-size: 14px; text-transform: uppercase; letter-spacing: 0.05em;
     color: var(--muted); margin: 30px 0 10px; font-weight: 600; }
.empty { color: var(--muted); font-size: 14px; padding: 15px; }
`;

function page(title, body) {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head><body><div class="wrap">${body}</div></body></html>`;
}

/** The page the scanning device lands on in send mode. */
function downloadPage({ files, base, twoWay }) {
  const total = files.reduce((sum, f) => sum + f.size, 0);

  const rows = files
    .map(
      (file, index) => `<a class="row" href="${base}/f/${index}" download>
  <div class="grow"><div class="name">${escapeHtml(file.name)}</div>
  <div class="meta">${formatSize(file.size)}</div></div>
  <div class="tag">Save</div></a>`,
    )
    .join('');

  const zip =
    files.length > 1
      ? `<a class="btn" href="${base}/zip">Download all (${formatSize(total)})</a>`
      : '';

  return page(
    files.length === 1 ? files[0].name : `${files.length} files`,
    `<h1>Files ready</h1>
<div class="sub">${files.length} file${files.length === 1 ? '' : 's'} &middot; ${formatSize(total)}</div>
<div class="card">${rows}</div>
${zip}
${twoWay ? uploadSection(`${base}/up`, 'Send files back') : ''}`,
  );
}

/** The page the scanning device lands on in receive mode. */
function uploadPage({ base, target }) {
  return page(
    'Send files',
    `<h1>Send files</h1>
<div class="sub">They land in <strong>${escapeHtml(target)}</strong> on the other device.</div>
${uploadSection(`${base}/up`, null)}`,
  );
}

/** Shared uploader markup plus its script; `endpoint` receives the PUTs. */
function uploadSection(endpoint, heading) {
  return `${heading ? `<h2>${escapeHtml(heading)}</h2>` : ''}
<div class="drop" id="drop">
  <div><strong>Tap to choose files</strong></div>
  <div style="font-size:14px;margin-top:6px">or drag them here</div>
</div>
<input type="file" id="picker" multiple hidden>
<div class="card" id="list" style="margin-top:16px;display:none"></div>
<script>
(function () {
  var endpoint = ${JSON.stringify(endpoint)};
  var drop = document.getElementById('drop');
  var picker = document.getElementById('picker');
  var list = document.getElementById('list');
  var queue = [];
  var active = 0;

  function size(bytes) {
    var units = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0, v = bytes;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return (v < 10 && i > 0 ? v.toFixed(1) : Math.round(v)) + ' ' + units[i];
  }

  function addRow(file) {
    list.style.display = '';
    var row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = '<div class="grow"><div class="name"></div>' +
      '<div class="bar"><i></i></div></div><div class="tag">waiting</div>';
    row.querySelector('.name').textContent = file.name;
    row.querySelector('.tag').textContent = size(file.size);
    list.appendChild(row);
    return row;
  }

  function send(item, done) {
    var xhr = new XMLHttpRequest();
    var bar = item.row.querySelector('.bar > i');
    var tag = item.row.querySelector('.tag');
    xhr.open('PUT', endpoint + '?name=' + encodeURIComponent(item.file.name));
    xhr.upload.onprogress = function (e) {
      if (!e.lengthComputable) return;
      var pct = Math.round((e.loaded / e.total) * 100);
      bar.style.width = pct + '%';
      tag.textContent = pct + '%';
    };
    xhr.onload = function () {
      if (xhr.status >= 200 && xhr.status < 300) {
        item.row.className = 'row done';
        bar.style.width = '100%';
        tag.textContent = 'sent';
      } else {
        item.row.className = 'row err';
        tag.textContent = 'failed';
      }
      done();
    };
    xhr.onerror = function () {
      item.row.className = 'row err';
      tag.textContent = 'failed';
      done();
    };
    xhr.send(item.file);
  }

  // Two at a time: enough to keep the link busy without starving any one file.
  function pump() {
    while (active < 2 && queue.length) {
      active++;
      send(queue.shift(), function () { active--; pump(); });
    }
  }

  function add(files) {
    for (var i = 0; i < files.length; i++) {
      queue.push({ file: files[i], row: addRow(files[i]) });
    }
    pump();
  }

  drop.addEventListener('click', function () { picker.click(); });
  picker.addEventListener('change', function () { add(picker.files); picker.value = ''; });
  ['dragenter', 'dragover'].forEach(function (name) {
    drop.addEventListener(name, function (e) { e.preventDefault(); drop.classList.add('over'); });
  });
  ['dragleave', 'drop'].forEach(function (name) {
    drop.addEventListener(name, function (e) { e.preventDefault(); drop.classList.remove('over'); });
  });
  drop.addEventListener('drop', function (e) {
    if (e.dataTransfer && e.dataTransfer.files.length) add(e.dataTransfer.files);
  });
})();
</script>`;
}

function notFoundPage() {
  return page(
    'Not found',
    `<h1>Nothing here</h1>
<div class="sub">This link is wrong or the share has already been stopped.
Ask for a fresh QR code.</div>`,
  );
}

module.exports = { downloadPage, uploadPage, notFoundPage, escapeHtml };
