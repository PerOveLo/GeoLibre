import type { IControl, Map as MapLibreMap } from "maplibre-gl";
import type { Layer } from "@deck.gl/core";
import type { MapboxOverlay } from "@deck.gl/mapbox";
import type {
  GeoLibreAppAPI,
  GeoLibreDeckGL,
  GeoLibreMapControlPosition,
  GeoLibrePlugin,
} from "../types";
import { ensureMercatorProjection } from "./map-projection-utils";

/**
 * Companion plugin for the standalone `tools/tileset-server`. It drives that
 * local server from inside GeoLibre: mount a folder (e.g. an LCC Studio 3D Tiles
 * export), get back a URL, render mesh/point tilesets on the map via deck.gl's
 * Tile3DLayer, and copy the LAN URL to paste into Cesium for Unreal on other
 * machines.
 *
 * A plugin runs in the browser and cannot open a LAN server itself — that is
 * why the serving lives in the external Node tool. This plugin is the control
 * surface for it. Gaussian-splat content (e.g. SOG) will not render here; use
 * the Unreal/LAN URL for that.
 */

export const TILESET_SERVER_PLUGIN_ID = "geolibre-tileset-server";
const SERVER_URL_STORAGE_KEY = "geolibre.tilesetServer.baseUrl";
// Desktop CSP allows connect-src to http://127.0.0.1:* (not the name
// "localhost"), so default to the loopback IP.
const DEFAULT_SERVER_URL = "http://127.0.0.1:8088";

interface TilesetEntry {
  rel: string;
  localhost: string;
  lan: string[];
}
interface MountEntry {
  id: string;
  name: string;
  kind: string;
  tilesets: TilesetEntry[];
  assets: TilesetEntry[];
}
interface ServerState {
  port: number;
  hosts: string[];
  mounts: MountEntry[];
}

// --- deck.gl Tile3DLayer overlay (module singleton) ------------------------

let overlay: MapboxOverlay | null = null;
let overlayMounted = false;
let deckGL: GeoLibreDeckGL | null = null;
let appRef: GeoLibreAppAPI | null = null;
/** Tileset URL -> stable deck layer id, for the tilesets currently shown. */
const activeTilesets = new Map<string, string>();
/** Tileset URL -> the view to fly to (filled when the tileset's root loads). */
const tilesetCenters = new Map<
  string,
  { center: [number, number]; zoom: number }
>();
let layerSeq = 0;
const overlayListeners = new Set<() => void>();

function notifyOverlayChange(): void {
  for (const listener of overlayListeners) listener();
}

async function ensureOverlay(app: GeoLibreAppAPI): Promise<boolean> {
  appRef = app;
  if (!app.getDeckGL) return false;
  deckGL ??= await app.getDeckGL();
  if (!overlay) {
    overlay = new deckGL.mapbox.MapboxOverlay({ interleaved: false, layers: [] });
  }
  if (!overlayMounted) {
    // The overlay canvas fills the map and aligns only from the top-left corner
    // (same constraint as the deck-viz overlay).
    if (!app.addMapControl(overlay, "top-left")) return false;
    overlayMounted = true;
  }
  return true;
}

function renderOverlay(): void {
  if (!overlay || !deckGL) return;
  const { Tile3DLayer } = deckGL.geoLayers;
  const layers: Layer[] = [];
  for (const [url, id] of activeTilesets) {
    try {
      layers.push(
        new Tile3DLayer({
          id,
          data: url,
          pickable: false,
          onTilesetLoad: (tileset) => {
            const c = tileset.cartographicCenter;
            if (c) {
              const view = {
                center: [c[0], c[1]] as [number, number],
                zoom: typeof tileset.zoom === "number" ? tileset.zoom : 16,
              };
              tilesetCenters.set(url, view);
              // Auto-frame the tileset the first time it streams in.
              appRef?.getMap?.()?.flyTo(view);
            }
            notifyOverlayChange();
          },
        }) as unknown as Layer,
      );
    } catch (error) {
      console.warn("[GeoLibre] tileset-server: build layer failed", error);
    }
  }
  overlay.setProps({ layers });
}

async function showTileset(app: GeoLibreAppAPI, url: string): Promise<void> {
  // Tile3DLayer renders in a Mercator viewport; globe projection will not align.
  ensureMercatorProjection(app.getMap?.());
  if (!(await ensureOverlay(app))) {
    throw new Error("The map is not ready yet — try again in a moment.");
  }
  if (!activeTilesets.has(url)) {
    activeTilesets.set(url, `tileset-server-${++layerSeq}`);
  }
  renderOverlay();
  notifyOverlayChange();
}

function hideTileset(url: string): void {
  if (activeTilesets.delete(url)) {
    renderOverlay();
    notifyOverlayChange();
  }
}

/** Fly to a tileset's stored center. Returns false if it hasn't loaded yet. */
function zoomToTileset(app: GeoLibreAppAPI, url: string): boolean {
  const view = tilesetCenters.get(url);
  const map = app.getMap?.();
  if (view && map) {
    map.flyTo(view);
    return true;
  }
  return false;
}

function teardownOverlay(app: GeoLibreAppAPI): void {
  activeTilesets.clear();
  tilesetCenters.clear();
  overlay?.setProps({ layers: [] });
  if (overlay && overlayMounted) {
    try {
      app.removeMapControl(overlay);
    } catch {
      // Map may already be gone.
    }
  }
  overlay = null;
  overlayMounted = false;
  notifyOverlayChange();
}

// --- server API ------------------------------------------------------------

function getServerBaseUrl(): string {
  if (typeof window === "undefined") return DEFAULT_SERVER_URL;
  return (
    window.localStorage.getItem(SERVER_URL_STORAGE_KEY)?.trim() ||
    DEFAULT_SERVER_URL
  );
}

function setServerBaseUrl(url: string): void {
  if (typeof window !== "undefined") {
    window.localStorage.setItem(SERVER_URL_STORAGE_KEY, url.trim());
  }
}

async function fetchServerState(base: string): Promise<ServerState> {
  const res = await fetch(`${base.replace(/\/$/, "")}/api/state`);
  if (!res.ok) throw new Error(`Server responded ${res.status}`);
  return res.json();
}

async function mountFolder(base: string, path: string): Promise<void> {
  const res = await fetch(`${base.replace(/\/$/, "")}/api/mount`, {
    method: "POST",
    body: JSON.stringify({ path }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Server responded ${res.status}`);
}

// --- the map control (panel UI) --------------------------------------------

class TilesetServerControl implements IControl {
  private container: HTMLElement | null = null;
  private panel: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private listEl: HTMLElement | null = null;
  private app: GeoLibreAppAPI;
  private position: GeoLibreMapControlPosition = "top-right";
  private unsubscribe: (() => void) | null = null;

  constructor(app: GeoLibreAppAPI, position: GeoLibreMapControlPosition) {
    this.app = app;
    this.position = position;
  }

  onAdd(_map: MapLibreMap): HTMLElement {
    const container = document.createElement("div");
    container.className =
      "maplibregl-ctrl maplibregl-ctrl-group geolibre-tileset-server";

    const button = document.createElement("button");
    button.type = "button";
    button.title = "3D Tileset Server";
    button.setAttribute("aria-label", "3D Tileset Server");
    button.textContent = "3D";
    button.style.fontWeight = "600";
    button.onclick = () => this.togglePanel();
    container.appendChild(button);

    const panel = document.createElement("div");
    panel.className = "geolibre-tileset-server-panel";
    panel.style.display = "none";
    panel.innerHTML = this.panelHtml();
    container.appendChild(panel);
    this.panel = panel;
    this.statusEl = panel.querySelector(".gts-status");
    this.listEl = panel.querySelector(".gts-list");

    (panel.querySelector(".gts-server") as HTMLInputElement).value =
      getServerBaseUrl();
    panel.querySelector(".gts-open")?.addEventListener("click", () => {
      window.open(this.readServer(), "_blank", "noopener");
    });
    panel.querySelector(".gts-serve")?.addEventListener("click", () => {
      void this.handleServe();
    });
    panel.querySelector(".gts-refresh")?.addEventListener("click", () => {
      void this.refresh();
    });

    const overlayListener = () => this.renderList();
    overlayListeners.add(overlayListener);
    this.unsubscribe = () => overlayListeners.delete(overlayListener);

    this.container = container;
    return container;
  }

  onRemove(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    teardownOverlay(this.app);
    this.container?.parentNode?.removeChild(this.container);
    this.container = null;
  }

  getDefaultPosition(): GeoLibreMapControlPosition {
    return this.position;
  }

  private panelHtml(): string {
    return `
      <div class="gts-head">3D Tileset Server</div>
      <label class="gts-label">1. Server (host:port only)</label>
      <div class="gts-row">
        <input class="gts-server" type="text" spellcheck="false" placeholder="http://127.0.0.1:8088" />
        <button class="gts-open" type="button" title="Open the server's web control panel">Open</button>
        <button class="gts-refresh" type="button" title="Re-check the connection">Refresh</button>
      </div>
      <div class="gts-hint">Not the tileset URL — just the address, e.g. http://127.0.0.1:8088</div>
      <label class="gts-label">2. Folder to serve (path on the server's PC)</label>
      <div class="gts-row">
        <input class="gts-path" type="text" placeholder="e.g. X:\\2023\\08 Hus\\Huset\\3dtiles\\3dtiles-result" spellcheck="false" />
        <button class="gts-serve" type="button">Serve</button>
      </div>
      <div class="gts-status" role="status"></div>
      <label class="gts-label">3. Tilesets</label>
      <div class="gts-list"></div>
    `;
  }

  private togglePanel(): void {
    if (!this.panel) return;
    const open = this.panel.style.display !== "none";
    this.panel.style.display = open ? "none" : "block";
    if (!open) void this.refresh();
  }

  private readServer(): string {
    const input = this.panel?.querySelector(".gts-server") as HTMLInputElement;
    let value = input?.value.trim() || DEFAULT_SERVER_URL;
    // Be forgiving: if a full tileset URL was pasted here (a common mistake),
    // keep only the origin (http://host:port) so /api/* calls resolve.
    try {
      value = new URL(value).origin;
    } catch {
      value = DEFAULT_SERVER_URL;
    }
    if (input) input.value = value;
    setServerBaseUrl(value);
    return value;
  }

  private setStatus(message: string, isError = false): void {
    if (!this.statusEl) return;
    this.statusEl.textContent = message;
    this.statusEl.style.color = isError
      ? "var(--destructive, #ff6b6b)"
      : "var(--muted-foreground, #8b949e)";
  }

  private async handleServe(): Promise<void> {
    const base = this.readServer();
    const pathInput = this.panel?.querySelector(".gts-path") as HTMLInputElement;
    const path = pathInput?.value.trim();
    if (!path) {
      this.setStatus("Enter a folder path first.", true);
      return;
    }
    this.setStatus("Mounting…");
    try {
      await mountFolder(base, path);
      await this.refresh();
      this.setStatus("Mounted. Tilesets are listed below.");
    } catch (error) {
      this.setStatus(
        `Could not reach the server at ${base}. Is it running? (${
          error instanceof Error ? error.message : String(error)
        })`,
        true,
      );
    }
  }

  private async refresh(): Promise<void> {
    const base = this.readServer();
    try {
      const state = await fetchServerState(base);
      this.renderList(state);
    } catch (error) {
      this.renderList();
      this.setStatus(
        `Not connected to ${base}. Start the tileset-server tool, then Refresh. (${
          error instanceof Error ? error.message : String(error)
        })`,
        true,
      );
    }
  }

  private lastState: ServerState | null = null;

  private renderList(state?: ServerState): void {
    if (state) this.lastState = state;
    const data = this.lastState;
    if (!this.listEl) return;
    if (!data || data.mounts.length === 0) {
      this.listEl.innerHTML =
        '<div class="gts-empty">No served folders yet.</div>';
      return;
    }
    this.listEl.innerHTML = "";
    for (const mount of data.mounts) {
      const tilesets = mount.tilesets.length
        ? mount.tilesets
        : [{ rel: "(no tileset.json found)", localhost: "", lan: [] }];
      for (const t of tilesets) {
        const row = document.createElement("div");
        row.className = "gts-item";
        const shown = activeTilesets.has(t.localhost);
        const lanUrl = t.lan[0] || t.localhost;
        row.innerHTML = `
          <div class="gts-item-name" title="${escapeHtml(mount.name)}">${escapeHtml(
            mount.name,
          )} <small>· ${escapeHtml(t.rel)}</small></div>
          <div class="gts-item-actions"></div>`;
        const actions = row.querySelector(".gts-item-actions") as HTMLElement;
        if (t.localhost) {
          const addBtn = document.createElement("button");
          addBtn.type = "button";
          addBtn.className = shown ? "" : "gts-primary";
          addBtn.textContent = shown ? "Hide" : "Add to map";
          addBtn.onclick = () => {
            if (activeTilesets.has(t.localhost)) {
              hideTileset(t.localhost);
              this.setStatus("Removed from map.");
            } else {
              this.setStatus("Loading tileset onto the map…");
              showTileset(this.app, t.localhost)
                .then(() => this.setStatus("Added. (Mesh/point tiles only.)"))
                .catch((e) => this.setStatus(String(e?.message || e), true));
            }
          };
          actions.appendChild(addBtn);

          const zoomBtn = document.createElement("button");
          zoomBtn.type = "button";
          zoomBtn.textContent = "Zoom to";
          zoomBtn.title = "Fly the camera to this tileset";
          zoomBtn.onclick = () => {
            if (!activeTilesets.has(t.localhost)) {
              // Not on the map yet: add it; it auto-frames when it loads.
              this.setStatus("Loading tileset onto the map…");
              showTileset(this.app, t.localhost)
                .then(() => this.setStatus("Added — framing when it loads…"))
                .catch((e) => this.setStatus(String(e?.message || e), true));
              return;
            }
            if (zoomToTileset(this.app, t.localhost)) {
              this.setStatus("Zoomed to tileset.");
            } else {
              this.setStatus("Still loading — it will frame when ready.");
            }
          };
          actions.appendChild(zoomBtn);

          const lanBtn = document.createElement("button");
          lanBtn.type = "button";
          lanBtn.textContent = "Copy Unreal URL";
          lanBtn.title = lanUrl;
          lanBtn.onclick = () => {
            void navigator.clipboard.writeText(lanUrl);
            this.setStatus(`Copied: ${lanUrl}`);
          };
          actions.appendChild(lanBtn);
        }
        this.listEl.appendChild(row);
      }
      // Standalone files (.ply / splat / point cloud): no map rendering here,
      // just copyable URLs. For a splat .ply, paste the localhost URL into
      // Add Data → Gaussian splats.
      for (const a of mount.assets ?? []) {
        const fileRow = document.createElement("div");
        fileRow.className = "gts-item";
        fileRow.innerHTML = `
          <div class="gts-item-name">${escapeHtml(a.rel)} <small>· file</small></div>
          <div class="gts-item-actions"></div>`;
        const fileActions = fileRow.querySelector(
          ".gts-item-actions",
        ) as HTMLElement;
        const fileLan = a.lan[0] || a.localhost;
        const copyLocal = document.createElement("button");
        copyLocal.type = "button";
        copyLocal.className = "gts-primary";
        copyLocal.textContent = "Copy localhost URL";
        copyLocal.title = a.localhost;
        copyLocal.onclick = () => {
          void navigator.clipboard.writeText(a.localhost);
          this.setStatus(`Copied: ${a.localhost}`);
        };
        fileActions.appendChild(copyLocal);
        const copyLan = document.createElement("button");
        copyLan.type = "button";
        copyLan.textContent = "Copy LAN URL";
        copyLan.title = fileLan;
        copyLan.onclick = () => {
          void navigator.clipboard.writeText(fileLan);
          this.setStatus(`Copied: ${fileLan}`);
        };
        fileActions.appendChild(copyLan);
        this.listEl.appendChild(fileRow);
      }
    }
  }
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"]/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c,
  );
}

// --- plugin definition -----------------------------------------------------

let control: TilesetServerControl | null = null;
let controlPosition: GeoLibreMapControlPosition = "top-right";

export const maplibreTilesetServerPlugin: GeoLibrePlugin = {
  id: TILESET_SERVER_PLUGIN_ID,
  name: "3D Tileset Server",
  version: "0.1.0",
  activate(app: GeoLibreAppAPI) {
    if (control) return true;
    control = new TilesetServerControl(app, controlPosition);
    if (!app.addMapControl(control, controlPosition)) {
      control = null;
      return false;
    }
    return true;
  },
  deactivate(app: GeoLibreAppAPI) {
    if (control) {
      app.removeMapControl(control);
      control = null;
    }
  },
  getMapControlPosition() {
    return controlPosition;
  },
  setMapControlPosition(app: GeoLibreAppAPI, position) {
    controlPosition = position;
    if (control) {
      app.removeMapControl(control);
      control = new TilesetServerControl(app, controlPosition);
      app.addMapControl(control, controlPosition);
    }
    return true;
  },
};
