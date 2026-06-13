import { DEFAULT_LAYER_STYLE, type GeoLibreLayer } from "@geolibre/core";
import type { Feature, FeatureCollection, Point } from "geojson";

/**
 * Curated catalog of open Norwegian geodata, wired so a layer can be added with
 * a single click. Every endpoint here is a public, no-auth service from a
 * national provider (Kartverket, Geonorge/Høydedata, NVE, Statens vegvesen,
 * Bane NOR, Urban Sharing). They cover the whole country, so the two demo
 * cities (Oslo and Kristiansand) — and anywhere else in Norway — work the same.
 *
 * The endpoints were verified live; if a provider renames a service this file
 * is the single place to update it.
 */

export type NorwegianCityId = "oslo" | "kristiansand";

export interface NorwegianCity {
  id: NorwegianCityId;
  name: string;
  /** [west, south, east, north] in EPSG:4326. */
  bounds: [number, number, number, number];
}

export const NORWEGIAN_CITIES: NorwegianCity[] = [
  {
    id: "oslo",
    name: "Oslo",
    bounds: [10.55, 59.8, 10.95, 60.02],
  },
  {
    id: "kristiansand",
    name: "Kristiansand",
    bounds: [7.85, 58.07, 8.12, 58.21],
  },
];

export type NorwegianCategory =
  | "basemap"
  | "lidar"
  | "flood"
  | "noise"
  | "mobility";

export const NORWEGIAN_CATEGORY_LABELS: Record<NorwegianCategory, string> = {
  basemap: "Basemaps · Kartverket",
  lidar: "Lidar & terrain · Høydedata",
  flood: "Flood · NVE",
  noise: "Noise (T-1442) · Miljødirektoratet",
  mobility: "Mobility · live",
};

/** A raster XYZ/WMTS tile template (Kartverket basemap caches). */
interface XyzSource {
  type: "xyz";
  /** `{z}`/`{x}`/`{y}` template. */
  url: string;
  tileSize?: number;
}

/** A WMS GetMap layer (NVE flood, Høydedata hillshade, noise services). */
interface WmsSource {
  type: "wms";
  endpoint: string;
  layers: string;
  format?: string;
  transparent?: boolean;
  tileSize?: number;
}

/** A live GBFS city-bike station feed, fetched and converted to points. */
interface GbfsSource {
  type: "gbfs";
  /** `station_information.json` URL. */
  url: string;
}

export type NorwegianSource = XyzSource | WmsSource | GbfsSource;

export interface NorwegianDataset {
  id: string;
  category: NorwegianCategory;
  name: string;
  description: string;
  attribution: string;
  source: NorwegianSource;
}

const KARTVERKET_ATTRIBUTION = "© Kartverket";
const NVE_ATTRIBUTION = "© NVE";
const HOYDEDATA_ATTRIBUTION = "© Kartverket / Geovekst (Høydedata)";

function kartverketWmtsUrl(layer: string): string {
  return `https://cache.kartverket.no/v1/wmts/1.0.0/${layer}/default/webmercator/{z}/{y}/{x}.png`;
}

export const NORWEGIAN_DATASETS: NorwegianDataset[] = [
  // --- Basemaps (Kartverket WMTS cache, webmercator) ---
  {
    id: "kv-topo",
    category: "basemap",
    name: "Topographic map (Topografisk norgeskart)",
    description: "Kartverket's standard topographic basemap.",
    attribution: KARTVERKET_ATTRIBUTION,
    source: { type: "xyz", url: kartverketWmtsUrl("topo") },
  },
  {
    id: "kv-topo-gray",
    category: "basemap",
    name: "Topographic grayscale (Gråtone)",
    description: "Muted grayscale topographic basemap, good under overlays.",
    attribution: KARTVERKET_ATTRIBUTION,
    source: { type: "xyz", url: kartverketWmtsUrl("topograatone") },
  },
  {
    id: "kv-toporaster",
    category: "basemap",
    name: "Raster topographic (Toporaster)",
    description: "Scanned-style raster topographic map.",
    attribution: KARTVERKET_ATTRIBUTION,
    source: { type: "xyz", url: kartverketWmtsUrl("toporaster") },
  },
  {
    id: "kv-sjokart",
    category: "basemap",
    name: "Nautical charts (Sjøkart)",
    description: "Kartverket marine/nautical raster charts.",
    attribution: KARTVERKET_ATTRIBUTION,
    source: { type: "xyz", url: kartverketWmtsUrl("sjokartraster") },
  },

  // --- Lidar / terrain (Høydedata WMS, national lidar model) ---
  {
    id: "hd-dtm-hillshade",
    category: "lidar",
    name: "Lidar terrain hillshade (DTM)",
    description:
      "Shaded relief from the national lidar digital terrain model (bare earth).",
    attribution: HOYDEDATA_ATTRIBUTION,
    source: {
      type: "wms",
      endpoint: "https://wms.geonorge.no/skwms1/wms.hoyde-dtm-nhm-25833",
      layers: "NHM_DTM_25833",
    },
  },
  {
    id: "hd-dom-hillshade",
    category: "lidar",
    name: "Lidar surface hillshade (DOM)",
    description:
      "Shaded relief from the national lidar digital surface model (incl. buildings & trees).",
    attribution: HOYDEDATA_ATTRIBUTION,
    source: {
      type: "wms",
      endpoint: "https://wms.geonorge.no/skwms1/wms.hoyde-dom-nhm-25833",
      layers: "NHM_DOM_25833",
    },
  },

  // --- Flood (NVE) ---
  {
    id: "nve-flomsone-200",
    category: "flood",
    name: "Flood zones – 200-year (Flomsone)",
    description:
      "NVE detailed flood inundation zones for a 200-year flood (mapped river reaches).",
    attribution: NVE_ATTRIBUTION,
    source: {
      type: "wms",
      endpoint:
        "https://kart.nve.no/enterprise/services/Flomsoner2/MapServer/WMSServer",
      layers: "Flomsone_200arsflom",
    },
  },
  {
    id: "nve-flom-aktsomhet",
    category: "flood",
    name: "Flood awareness areas (Aktsomhetsområde)",
    description:
      "NVE nationwide flood-prone awareness areas (coarse, full national coverage).",
    attribution: NVE_ATTRIBUTION,
    source: {
      type: "wms",
      endpoint:
        "https://kart.nve.no/enterprise/services/Flomaktsomhet/MapServer/WMSServer",
      layers: "Flom_aktsomhetsomrade",
    },
  },

  // --- Noise, guideline T-1442 ---
  {
    id: "noise-road-lden",
    category: "noise",
    name: "Road traffic noise – Lden (T-1442)",
    description:
      "Statens vegvesen strategic road-noise map, day-evening-night level (Lden).",
    attribution: "© Statens vegvesen",
    source: {
      type: "wms",
      endpoint: "https://www.vegvesen.no/kart/ogc/norstoy_1_0/ows",
      layers: "Strategiskstoykart_lden",
    },
  },
  {
    id: "noise-road-warning",
    category: "noise",
    name: "Road noise warning zones (Støyvarselkart)",
    description:
      "Yellow/red road-noise advisory zones used in land-use planning (T-1442).",
    attribution: "© Statens vegvesen",
    source: {
      type: "wms",
      endpoint: "https://www.vegvesen.no/kart/ogc/norstoy_1_0/ows",
      layers: "Stoyvarselkart",
    },
  },
  {
    id: "noise-rail",
    category: "noise",
    name: "Railway noise zones (Bane NOR)",
    description: "Bane NOR railway-network noise zones (T-1442).",
    attribution: "© Bane NOR",
    source: {
      type: "wms",
      endpoint: "https://wms.geonorge.no/skwms1/wms.stoysonerjernbanenett",
      layers: "stoy",
    },
  },

  // --- Mobility (live GBFS city-bike feeds) ---
  {
    id: "bike-oslo",
    category: "mobility",
    name: "City bikes – Oslo (Oslo Bysykkel, live)",
    description: "Live Oslo Bysykkel docking stations with capacity.",
    attribution: "© Oslo Bysykkel / Urban Sharing",
    source: {
      type: "gbfs",
      url: "https://gbfs.urbansharing.com/oslobysykkel.no/station_information.json",
    },
  },
  {
    id: "bike-bergen",
    category: "mobility",
    name: "City bikes – Bergen (Bergen Bysykkel, live)",
    description: "Live Bergen Bysykkel docking stations with capacity.",
    attribution: "© Bergen Bysykkel / Urban Sharing",
    source: {
      type: "gbfs",
      url: "https://gbfs.urbansharing.com/bergenbysykkel.no/station_information.json",
    },
  },
  {
    id: "bike-trondheim",
    category: "mobility",
    name: "City bikes – Trondheim (Trondheim Bysykkel, live)",
    description: "Live Trondheim Bysykkel docking stations with capacity.",
    attribution: "© Trondheim Bysykkel / Urban Sharing",
    source: {
      type: "gbfs",
      url: "https://gbfs.urbansharing.com/trondheimbysykkel.no/station_information.json",
    },
  },
];

export function getNorwegianDatasetsByCategory(): Array<{
  category: NorwegianCategory;
  label: string;
  datasets: NorwegianDataset[];
}> {
  return (
    Object.keys(NORWEGIAN_CATEGORY_LABELS) as NorwegianCategory[]
  ).map((category) => ({
    category,
    label: NORWEGIAN_CATEGORY_LABELS[category],
    datasets: NORWEGIAN_DATASETS.filter((d) => d.category === category),
  }));
}

/**
 * Build a tiled WMS GetMap URL template (WMS 1.1.1, EPSG:3857). MapLibre
 * substitutes the `{bbox-epsg-3857}` token per tile. Mirrors the builder used
 * by the generic "Add WMS Layer" dialog.
 */
export function buildNorwegianWmsTileUrl(source: WmsSource): string {
  const params: Array<[string, string]> = [
    ["SERVICE", "WMS"],
    ["REQUEST", "GetMap"],
    ["VERSION", "1.1.1"],
    ["LAYERS", source.layers],
    ["STYLES", ""],
    ["FORMAT", source.format ?? "image/png"],
    ["TRANSPARENT", source.transparent === false ? "FALSE" : "TRUE"],
    ["SRS", "EPSG:3857"],
    ["BBOX", "{bbox-epsg-3857}"],
    ["WIDTH", String(source.tileSize ?? 256)],
    ["HEIGHT", String(source.tileSize ?? 256)],
  ];
  const separator = source.endpoint.includes("?") ? "&" : "?";
  const query = params
    .map(([key, value]) => {
      const encoded =
        value === "{bbox-epsg-3857}" ? value : encodeURIComponent(value);
      return `${encodeURIComponent(key)}=${encoded}`;
    })
    .join("&");
  return `${source.endpoint}${separator}${query}`;
}

/** Convert a GBFS `station_information.json` payload into a point layer. */
export function gbfsStationsToFeatureCollection(
  payload: unknown,
): FeatureCollection<Point> {
  const stations =
    (payload as { data?: { stations?: unknown[] } })?.data?.stations ?? [];
  const features: Feature<Point>[] = [];
  for (const raw of stations) {
    const station = raw as {
      lat?: number;
      lon?: number;
      name?: string;
      address?: string;
      capacity?: number;
      station_id?: string;
    };
    if (
      typeof station.lat !== "number" ||
      typeof station.lon !== "number" ||
      !Number.isFinite(station.lat) ||
      !Number.isFinite(station.lon)
    ) {
      continue;
    }
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [station.lon, station.lat] },
      properties: {
        name: station.name ?? "",
        address: station.address ?? "",
        capacity: station.capacity ?? null,
        station_id: station.station_id ?? "",
      },
    });
  }
  return { type: "FeatureCollection", features };
}

function createLayerId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function baseLayer(
  dataset: NorwegianDataset,
  type: GeoLibreLayer["type"],
  source: Record<string, unknown>,
  metadata: Record<string, unknown>,
): GeoLibreLayer {
  return {
    id: createLayerId(),
    name: dataset.name,
    type,
    source,
    visible: true,
    opacity: 1,
    style: { ...DEFAULT_LAYER_STYLE },
    metadata: { norwegianDatasetId: dataset.id, ...metadata },
  };
}

/**
 * Build a store layer for a dataset. Raster (XYZ/WMS) datasets resolve
 * synchronously; GBFS mobility datasets fetch and convert their live feed, so
 * the result is always awaited.
 */
export async function buildNorwegianLayer(
  dataset: NorwegianDataset,
): Promise<GeoLibreLayer> {
  const { source } = dataset;

  if (source.type === "xyz") {
    return baseLayer(
      dataset,
      "xyz",
      {
        type: "raster",
        tiles: [source.url],
        tileSize: source.tileSize ?? 256,
        url: source.url,
        attribution: dataset.attribution,
      },
      { sourceKind: "xyz-url", attribution: dataset.attribution },
    );
  }

  if (source.type === "wms") {
    const tileUrl = buildNorwegianWmsTileUrl(source);
    return baseLayer(
      dataset,
      "wms",
      {
        type: "raster",
        tiles: [tileUrl],
        tileSize: source.tileSize ?? 256,
        url: source.endpoint,
        layers: source.layers,
        format: source.format ?? "image/png",
        transparent: source.transparent !== false,
        attribution: dataset.attribution,
      },
      { service: "wms", attribution: dataset.attribution },
    );
  }

  // GBFS: fetch the live station feed and convert to a point layer.
  const response = await fetch(source.url);
  if (!response.ok) {
    throw new Error(`Request failed with status ${response.status}`);
  }
  const geojson = gbfsStationsToFeatureCollection(await response.json());
  if (geojson.features.length === 0) {
    throw new Error("The live feed returned no stations.");
  }
  return {
    ...baseLayer(
      dataset,
      "geojson",
      { type: "geojson", url: source.url, attribution: dataset.attribution },
      {
        sourceKind: "gbfs",
        featureCount: geojson.features.length,
        attribution: dataset.attribution,
      },
    ),
    geojson,
    sourcePath: source.url,
  };
}
