# 3D Tileset Server

A tiny, dependency-free server that publishes a **3D Tiles / Gaussian-splat
export** (e.g. from XGRIDS **LCC Studio**) over HTTP so it can be streamed by
**Cesium for Unreal**, **GeoLibre**, or CesiumJS — including from **other
machines on your office LAN**. It sidesteps Cesium Ion uploads entirely: point
your viewer at a URL this tool prints.

It sets the headers a 3D Tiles client needs that a naive static server gets
wrong: permissive **CORS**, **byte-range** requests, and correct **MIME types**
for `.json`, `.glb`, `.b3dm`, `.pnts`, `.sog`, `.ktx2`, etc.

## Requirements

- **Node.js 18+** (Node 22 LTS recommended). No `npm install` — standard library only.

## Run it

From this folder:

```bash
node server.mjs            # serves on port 8088
node server.mjs --port 9000
```

Or on Windows, double-click **`start.bat`** (it opens the control panel for you).
On macOS/Linux: `./start.sh` (optionally `./start.sh 9000`).

The console prints the control-panel URL and your LAN address, e.g.:

```
  Control panel:  http://localhost:8088/
  On your LAN:     http://192.168.1.42:8088/
```

## Use the control panel

Open `http://localhost:8088/` in a browser. Two ways to publish a dataset:

1. **Serve a folder on this PC** (recommended for large exports — nothing is
   copied). Paste the full path to the export folder (the one containing
   `tileset.json`), e.g. `H:\00 claude\my-scan-3dtiles`, and click **Serve**.
2. **Upload a folder** — pick the export folder in the browser; it is copied
   into the tool (handy if the data should live with the server).

Each detected `tileset.json` is listed with a **localhost** URL and one
**LAN** URL per network interface, with **Copy** buttons. Tilesets nested up to
three levels deep are found automatically.

Standalone **files** are listed too — `.ply`, `.splat`, `.ksplat`, `.spz`,
`.sog`, `.las`, `.laz`, `.glb` (up to two levels deep) — each with the same
localhost/LAN URLs. So you can serve a single `.ply` without any `tileset.json`.
For a Gaussian-splat `.ply`, paste its **localhost** URL into GeoLibre's
**Add Data → Gaussian splats**.

## Point your viewer at it

- **Cesium for Unreal** (on this or any office PC): add a **Cesium3DTileset**
  actor → set **Source = From Url** → paste the **LAN** URL, e.g.
  `http://192.168.1.42:8088/t/<id>/tileset.json`.
- **GeoLibre**: **Add Data → 3D Tiles** → paste the URL. Or use the bundled
  **"3D Tileset Server" plugin** (Plugins menu) to mount a folder and add it to
  the map without leaving GeoLibre — see below.
- **CesiumJS**: `new Cesium.Cesium3DTileset({ url: "http://…/tileset.json" })`.

## Companion GeoLibre plugin

GeoLibre ships a **3D Tileset Server** plugin (enable it from the **Plugins**
menu) that talks to this tool: set the server address (default
`http://127.0.0.1:8088`), serve a folder, then **Add to map** (mesh/point
tilesets) or **Copy URL for Unreal** — one workflow. The plugin can't serve
files itself (browsers can't open a LAN port); this tool does the serving.

## Notes & limits

- **SOG / Gaussian splats:** this tool serves the bytes correctly, but whether a
  client *renders* them depends on the client. GeoLibre's web 3D stack renders
  **mesh/point** 3D Tiles, not splat-in-3D-Tiles, so SOG won't display inside
  GeoLibre. In **Cesium for Unreal**, splat rendering depends on your plugin
  version's 3D Gaussian Splatting support.
- **Windows firewall:** the first run pops a prompt to allow Node.js on
  **private networks** — click **Allow**, or office machines can't connect.
- **Security:** this is a local/LAN convenience tool. It serves whatever folder
  you mount (path-traversal outside the mount is blocked) with open CORS and no
  auth. Run it on a trusted network, not the public internet.
- **State:** served folders are remembered in `.tileset-server-mounts.json`;
  uploads live under `uploaded/`. Both are git-ignored.

## API (for scripting)

| Method & path | Body | Purpose |
| --- | --- | --- |
| `GET /api/state` | – | Port, LAN hosts, and mounts with tileset URLs |
| `POST /api/mount` | `{ "path": "…" }` | Serve a local folder in place |
| `POST /api/unmount` | `{ "id": "…" }` | Stop serving a mount |
| `GET /t/<id>/<file>` | – | Static tileset content (CORS + range) |
