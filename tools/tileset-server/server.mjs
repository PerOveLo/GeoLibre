#!/usr/bin/env node
// Standalone 3D Tileset / Gaussian-splat LAN server.
//
// Serves a local folder (e.g. an LCC Studio "3D Tiles" export containing a
// tileset.json) over HTTP with the headers a 3D Tiles client needs: permissive
// CORS, byte-range support, and correct MIME types. It binds to every network
// interface so Cesium for Unreal (and GeoLibre's 3D Tiles panel) on other office
// machines can stream the tileset by URL — no Cesium Ion upload required.
//
// Zero dependencies: Node 18+ standard library only. Run with `node server.mjs`.

import http from "node:http";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

const PORT = Number(
  process.env.PORT ?? argValue("--port") ?? 8088,
);
const MOUNTS_FILE = path.join(process.cwd(), ".tileset-server-mounts.json");
const UPLOAD_ROOT = path.join(process.cwd(), "uploaded");

/** id -> { id, name, dir, kind: "local" | "upload", tilesets: string[] } */
const mounts = new Map();

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

// --- MIME types (3D Tiles / glTF / splat content) -------------------------

const MIME = {
  ".json": "application/json",
  ".geojson": "application/json",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".b3dm": "application/octet-stream",
  ".i3dm": "application/octet-stream",
  ".pnts": "application/octet-stream",
  ".cmpt": "application/octet-stream",
  ".bin": "application/octet-stream",
  ".sog": "application/octet-stream",
  ".spz": "application/octet-stream",
  ".splat": "application/octet-stream",
  ".ksplat": "application/octet-stream",
  ".ply": "application/octet-stream",
  ".ktx2": "image/ktx2",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".bmp": "image/bmp",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

function mimeFor(file) {
  // A pre-gzipped asset (foo.glb.gz) keeps the inner type and is flagged with
  // Content-Encoding so the client transparently inflates it.
  let name = file;
  let encoding;
  if (name.toLowerCase().endsWith(".gz")) {
    encoding = "gzip";
    name = name.slice(0, -3);
  }
  const ext = path.extname(name).toLowerCase();
  return { type: MIME[ext] ?? "application/octet-stream", encoding };
}

// --- LAN address discovery -------------------------------------------------

function lanHosts() {
  const out = [];
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces ?? []) {
      if (i.family === "IPv4" && !i.internal) out.push(i.address);
    }
  }
  return out;
}

// --- mount persistence -----------------------------------------------------

async function loadMounts() {
  try {
    const raw = JSON.parse(await fs.readFile(MOUNTS_FILE, "utf8"));
    for (const m of raw) {
      try {
        await fs.access(m.dir);
        Object.assign(m, await scanMount(m.dir));
        mounts.set(m.id, m);
      } catch {
        // Drop mounts whose folder no longer exists.
      }
    }
  } catch {
    // No saved mounts yet.
  }
}

async function saveMounts() {
  const data = [...mounts.values()].map(({ id, name, dir, kind }) => ({
    id,
    name,
    dir,
    kind,
  }));
  await fs.writeFile(MOUNTS_FILE, JSON.stringify(data, null, 2));
}

/** Find tileset.json files up to 3 levels deep; returns paths relative to dir. */
async function findTilesets(dir, depth = 3, base = dir) {
  const found = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase() === "tileset.json") {
      found.push(path.relative(base, full).split(path.sep).join("/"));
    } else if (e.isDirectory() && depth > 0 && !e.name.startsWith(".")) {
      found.push(...(await findTilesets(full, depth - 1, base)));
    }
  }
  return found.sort((a, b) => a.split("/").length - b.split("/").length);
}

// Single-file viewable assets (splats / point clouds) — listed so a bare .ply
// gets a copyable localhost URL even without a tileset.json.
const VIEWABLE_ASSET_EXT = new Set([
  ".ply",
  ".splat",
  ".ksplat",
  ".spz",
  ".sog",
  ".las",
  ".laz",
  ".glb",
]);
const MAX_ASSETS = 60;

async function findAssets(dir, depth = 2, base = dir, acc = []) {
  if (acc.length >= MAX_ASSETS) return acc;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    if (acc.length >= MAX_ASSETS) break;
    const full = path.join(dir, e.name);
    const lower = e.name.toLowerCase();
    if (e.isFile()) {
      const ext = lower.endsWith(".copc.laz") ? ".laz" : path.extname(lower);
      if (VIEWABLE_ASSET_EXT.has(ext)) {
        acc.push(path.relative(base, full).split(path.sep).join("/"));
      }
    } else if (e.isDirectory() && depth > 0 && !e.name.startsWith(".")) {
      await findAssets(full, depth - 1, base, acc);
    }
  }
  return acc;
}

/** Scan a folder for both tilesets and standalone viewable files. */
async function scanMount(dir) {
  return { tilesets: await findTilesets(dir), assets: await findAssets(dir) };
}

// --- helpers ---------------------------------------------------------------

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
  res.setHeader(
    "Access-Control-Expose-Headers",
    "Content-Length, Content-Range, Accept-Ranges",
  );
}

function sendJson(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body));
  setCors(res);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": buf.length,
  });
  res.end(buf);
}

async function readBody(req, limit = 5 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("Body too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Resolve a request path inside a mount, refusing traversal outside it.
function safeJoin(rootDir, relPath) {
  const cleaned = decodeURIComponent(relPath).replace(/\\/g, "/");
  const resolved = path.resolve(rootDir, "." + path.posix.sep + cleaned);
  const rootResolved = path.resolve(rootDir);
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
    return null;
  }
  return resolved;
}

// Build localhost + LAN URLs for a list of relative paths within a mount.
function urlsForRels(mount, rels) {
  return rels.map((rel) => {
    const route = `/t/${mount.id}/${rel}`;
    return {
      rel,
      localhost: `http://localhost:${PORT}${route}`,
      lan: lanHosts().map((h) => `http://${h}:${PORT}${route}`),
    };
  });
}

function tilesetUrlsFor(mount) {
  return urlsForRels(
    mount,
    mount.tilesets.length ? mount.tilesets : ["tileset.json"],
  );
}

function mountSummary() {
  return [...mounts.values()].map((m) => ({
    id: m.id,
    name: m.name,
    dir: m.dir,
    kind: m.kind,
    tilesets: tilesetUrlsFor(m),
    assets: urlsForRels(m, m.assets ?? []),
  }));
}

// --- static file serving ---------------------------------------------------

async function serveFile(req, res, filePath) {
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    sendJson(res, 404, { error: "Not found" });
    return;
  }
  if (stat.isDirectory()) {
    return serveFile(req, res, path.join(filePath, "tileset.json"));
  }

  const { type, encoding } = mimeFor(filePath);
  setCors(res);
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", type);
  if (encoding) res.setHeader("Content-Encoding", encoding);
  res.setHeader("Cache-Control", "no-cache");

  const range = req.headers.range;
  if (range && !encoding) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      let start = m[1] === "" ? undefined : Number(m[1]);
      let end = m[2] === "" ? undefined : Number(m[2]);
      if (start === undefined && end !== undefined) {
        start = stat.size - end;
        end = stat.size - 1;
      } else {
        if (start === undefined) start = 0;
        if (end === undefined) end = stat.size - 1;
      }
      if (start > end || start < 0 || end >= stat.size) {
        res.writeHead(416, {
          "Content-Range": `bytes */${stat.size}`,
        });
        res.end();
        return;
      }
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${stat.size}`,
        "Content-Length": end - start + 1,
      });
      if (req.method === "HEAD") return res.end();
      createReadStream(filePath, { start, end }).pipe(res);
      return;
    }
  }

  res.writeHead(200, { "Content-Length": stat.size });
  if (req.method === "HEAD") return res.end();
  createReadStream(filePath).pipe(res);
}

// --- request router --------------------------------------------------------

async function handle(req, res) {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname;

  if (req.method === "OPTIONS") {
    setCors(res);
    res.writeHead(204);
    res.end();
    return;
  }

  if (pathname === "/" || pathname === "/index.html") {
    setCors(res);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(CONTROL_HTML);
    return;
  }

  if (pathname === "/api/state") {
    sendJson(res, 200, { port: PORT, hosts: lanHosts(), mounts: mountSummary() });
    return;
  }

  if (pathname === "/api/mount" && req.method === "POST") {
    try {
      const { path: dirPath, name } = JSON.parse(await readBody(req));
      const dir = path.resolve(String(dirPath || "").trim());
      const stat = await fs.stat(dir).catch(() => null);
      if (!stat || !stat.isDirectory()) {
        sendJson(res, 400, { error: `Not a folder: ${dir}` });
        return;
      }
      const scan = await scanMount(dir);
      const id = crypto.randomBytes(4).toString("hex");
      mounts.set(id, {
        id,
        name: name?.trim() || path.basename(dir) || id,
        dir,
        kind: "local",
        ...scan,
      });
      await saveMounts();
      sendJson(res, 200, {
        ok: true,
        id,
        tilesetCount: scan.tilesets.length,
        assetCount: scan.assets.length,
      });
    } catch (err) {
      sendJson(res, 400, { error: String(err?.message || err) });
    }
    return;
  }

  if (pathname === "/api/unmount" && req.method === "POST") {
    try {
      const { id } = JSON.parse(await readBody(req));
      const m = mounts.get(id);
      if (m?.kind === "upload") {
        await fs.rm(m.dir, { recursive: true, force: true }).catch(() => {});
      }
      mounts.delete(id);
      await saveMounts();
      sendJson(res, 200, { ok: true });
    } catch (err) {
      sendJson(res, 400, { error: String(err?.message || err) });
    }
    return;
  }

  if (pathname === "/api/upload-init" && req.method === "POST") {
    try {
      const { name } = JSON.parse(await readBody(req));
      const id = crypto.randomBytes(4).toString("hex");
      const dir = path.join(UPLOAD_ROOT, id);
      await fs.mkdir(dir, { recursive: true });
      mounts.set(id, {
        id,
        name: name?.trim() || `upload-${id}`,
        dir,
        kind: "upload",
        tilesets: [],
      });
      sendJson(res, 200, { ok: true, id });
    } catch (err) {
      sendJson(res, 400, { error: String(err?.message || err) });
    }
    return;
  }

  // PUT /api/upload/:id?rel=<webkitRelativePath>  (raw file body)
  if (pathname.startsWith("/api/upload/") && req.method === "PUT") {
    try {
      const id = pathname.slice("/api/upload/".length);
      const m = mounts.get(id);
      if (!m || m.kind !== "upload") {
        sendJson(res, 404, { error: "Unknown upload session" });
        return;
      }
      const rel = url.searchParams.get("rel") || "";
      const dest = safeJoin(m.dir, rel);
      if (!dest) {
        sendJson(res, 400, { error: "Bad path" });
        return;
      }
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, await readBody(req, 512 * 1024 * 1024));
      sendJson(res, 200, { ok: true });
    } catch (err) {
      sendJson(res, 400, { error: String(err?.message || err) });
    }
    return;
  }

  if (pathname.startsWith("/api/upload-finish/") && req.method === "POST") {
    try {
      const id = pathname.slice("/api/upload-finish/".length);
      const m = mounts.get(id);
      if (!m) {
        sendJson(res, 404, { error: "Unknown upload session" });
        return;
      }
      Object.assign(m, await scanMount(m.dir));
      await saveMounts();
      sendJson(res, 200, { ok: true, tilesetCount: m.tilesets.length });
    } catch (err) {
      sendJson(res, 400, { error: String(err?.message || err) });
    }
    return;
  }

  // Static tileset content: /t/:id/<relative path>
  if (pathname.startsWith("/t/")) {
    const rest = pathname.slice(3);
    const slash = rest.indexOf("/");
    const id = slash === -1 ? rest : rest.slice(0, slash);
    const rel = slash === -1 ? "" : rest.slice(slash + 1);
    const m = mounts.get(id);
    if (!m) {
      sendJson(res, 404, { error: "Unknown mount" });
      return;
    }
    const filePath = safeJoin(m.dir, rel || "tileset.json");
    if (!filePath) {
      sendJson(res, 400, { error: "Bad path" });
      return;
    }
    await serveFile(req, res, filePath);
    return;
  }

  sendJson(res, 404, { error: "Not found" });
}

// --- control panel UI (inline, no build step) ------------------------------

const CONTROL_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>3D Tileset Server</title>
<style>
  :root { color-scheme: dark; }
  body { font: 14px/1.5 system-ui, sans-serif; margin: 0; background: #0e1116; color: #e6edf3; }
  header { padding: 18px 22px; border-bottom: 1px solid #232a33; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .muted { color: #8b949e; }
  main { padding: 22px; max-width: 980px; }
  .card { background: #161b22; border: 1px solid #232a33; border-radius: 10px; padding: 16px; margin-bottom: 18px; }
  .card h2 { font-size: 14px; margin: 0 0 10px; text-transform: uppercase; letter-spacing: .04em; color: #8b949e; }
  input[type=text] { width: 100%; box-sizing: border-box; padding: 9px 11px; border-radius: 7px; border: 1px solid #30363d; background: #0d1117; color: #e6edf3; font: inherit; }
  button { font: inherit; padding: 8px 14px; border-radius: 7px; border: 1px solid #30363d; background: #21262d; color: #e6edf3; cursor: pointer; }
  button.primary { background: #1f6feb; border-color: #1f6feb; }
  button:hover { filter: brightness(1.12); }
  .row { display: flex; gap: 8px; align-items: center; }
  .mount { border: 1px solid #232a33; border-radius: 8px; padding: 12px; margin-top: 12px; }
  .mount .name { font-weight: 600; }
  .url { display: flex; gap: 6px; align-items: center; margin-top: 6px; }
  .url code { flex: 1; background: #0d1117; border: 1px solid #21262d; padding: 5px 8px; border-radius: 6px; overflow-x: auto; white-space: nowrap; }
  .tag { font-size: 11px; padding: 2px 6px; border-radius: 5px; background: #21262d; color: #8b949e; min-width: 64px; text-align: center; }
  .err { color: #ff7b72; margin-top: 8px; min-height: 18px; }
  .ok { color: #3fb950; }
  small { color: #8b949e; }
</style></head>
<body>
<header>
  <h1>3D Tileset Server <span class="muted" id="port"></span></h1>
  <div class="muted">Serve an LCC Studio / 3D Tiles export to Cesium for Unreal &amp; GeoLibre over your LAN — no Cesium Ion upload needed.</div>
</header>
<main>
  <div class="card">
    <h2>Serve a folder on this PC</h2>
    <small>Fastest for large datasets — nothing is copied. Paste the full path to the export folder (the one containing <code>tileset.json</code>).</small>
    <div class="row" style="margin-top:10px">
      <input id="path" type="text" placeholder="e.g. H:\\00 claude\\my-scan-3dtiles" />
      <button class="primary" onclick="mountLocal()">Serve</button>
    </div>
    <div class="err" id="mountErr"></div>
  </div>

  <div class="card">
    <h2>Upload a folder</h2>
    <small>Copies the export into the tool (good for sharing). Pick the export folder; subfolders are included.</small>
    <div class="row" style="margin-top:10px">
      <input id="folder" type="file" webkitdirectory directory multiple />
      <button class="primary" onclick="uploadFolder()">Upload</button>
      <span id="uploadStatus" class="muted"></span>
    </div>
    <div class="err" id="uploadErr"></div>
  </div>

  <div class="card">
    <h2>Served tilesets</h2>
    <div id="mounts"><span class="muted">None yet.</span></div>
  </div>

  <p><small>In Cesium for Unreal: add a <b>Cesium3DTileset</b> actor → <b>Source = From Url</b> → paste a <b>LAN</b> URL below.
  In GeoLibre: <b>Add Data → 3D Tiles</b> → paste the URL. First run on Windows, click <b>Allow</b> on the firewall prompt so office PCs can connect.</small></p>
</main>
<script>
async function api(path, opts) {
  const r = await fetch(path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}
function copy(text) { navigator.clipboard.writeText(text); }
async function refresh() {
  const s = await api('/api/state');
  document.getElementById('port').textContent = ':' + s.port;
  const host = location.hostname;
  const el = document.getElementById('mounts');
  if (!s.mounts.length) { el.innerHTML = '<span class="muted">None yet.</span>'; return; }
  el.innerHTML = '';
  for (const m of s.mounts) {
    const div = document.createElement('div');
    div.className = 'mount';
    let html = '<div class="row" style="justify-content:space-between">' +
      '<span class="name">' + esc(m.name) + ' <small>(' + m.kind + (m.tilesets.length ? '' : ', no tileset.json found') + ')</small></span>' +
      '<button onclick="unmount(\\'' + m.id + '\\')">Remove</button></div>';
    for (const t of m.tilesets) {
      html += urlRow('local', t.localhost);
      for (const lan of t.lan) html += urlRow('LAN', lan);
    }
    if ((m.assets || []).length) {
      html += '<div class="muted" style="margin-top:8px">Files (.ply / splat / point cloud)</div>';
      for (const a of m.assets) {
        html += '<div class="muted" style="margin-top:6px">' + esc(a.rel) + '</div>';
        html += urlRow('local', a.localhost);
        for (const lan of a.lan) html += urlRow('LAN', lan);
      }
    }
    div.innerHTML = html;
    el.appendChild(div);
  }
}
function urlRow(tag, url) {
  return '<div class="url"><span class="tag">' + tag + '</span><code>' + esc(url) +
    '</code><button onclick="copy(\\'' + url.replace(/'/g, "\\\\'") + '\\')">Copy</button></div>';
}
function esc(s) { return String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
async function mountLocal() {
  const err = document.getElementById('mountErr'); err.textContent = '';
  try {
    const path = document.getElementById('path').value;
    const r = await api('/api/mount', { method:'POST', body: JSON.stringify({ path }) });
    err.className = 'err ok';
    err.textContent = r.tilesetCount ? ('Serving — found ' + r.tilesetCount + ' tileset.json.') : 'Serving, but no tileset.json was found in that folder.';
    await refresh();
  } catch (e) { err.className = 'err'; err.textContent = e.message; }
}
async function uploadFolder() {
  const err = document.getElementById('uploadErr'); err.textContent = '';
  const status = document.getElementById('uploadStatus');
  const files = document.getElementById('folder').files;
  if (!files.length) { err.textContent = 'Pick a folder first.'; return; }
  try {
    const name = files[0].webkitRelativePath.split('/')[0] || 'upload';
    const { id } = await api('/api/upload-init', { method:'POST', body: JSON.stringify({ name }) });
    let n = 0;
    for (const f of files) {
      const rel = f.webkitRelativePath.split('/').slice(1).join('/') || f.name;
      await fetch('/api/upload/' + id + '?rel=' + encodeURIComponent(rel), { method:'PUT', body: f });
      status.textContent = 'Uploading ' + (++n) + '/' + files.length + '…';
    }
    await api('/api/upload-finish/' + id, { method:'POST' });
    status.textContent = 'Done (' + files.length + ' files).';
    await refresh();
  } catch (e) { err.textContent = e.message; }
}
async function unmount(id) { await api('/api/unmount', { method:'POST', body: JSON.stringify({ id }) }); refresh(); }
refresh();
setInterval(refresh, 5000);
</script>
</body></html>`;

// --- boot ------------------------------------------------------------------

async function main() {
  await fs.mkdir(UPLOAD_ROOT, { recursive: true }).catch(() => {});
  await loadMounts();
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      sendJson(res, 500, { error: String(err?.message || err) });
    });
  });
  server.listen(PORT, "0.0.0.0", () => {
    const hosts = lanHosts();
    console.log("\n  3D Tileset Server running");
    console.log("  Control panel:  http://localhost:" + PORT + "/");
    for (const h of hosts) console.log("  On your LAN:     http://" + h + ":" + PORT + "/");
    if (!hosts.length) console.log("  (no LAN address detected — localhost only)");
    console.log("\n  Open the control panel, add your export folder, copy the tileset URL.\n");
  });
}

main();
