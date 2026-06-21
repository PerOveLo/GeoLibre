import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildNorwegianLayer,
  buildNorwegianWmsTileUrl,
  gbfsStationsToFeatureCollection,
  getNorwegianDatasetsByCategory,
  NORWEGIAN_CITIES,
  NORWEGIAN_DATASETS,
} from "../apps/geolibre-desktop/src/lib/norwegian-data";

describe("Norwegian data catalog", () => {
  it("has unique dataset ids and complete metadata", () => {
    const ids = new Set<string>();
    for (const dataset of NORWEGIAN_DATASETS) {
      assert.ok(!ids.has(dataset.id), `duplicate id: ${dataset.id}`);
      ids.add(dataset.id);
      assert.ok(dataset.name.trim().length > 0, `${dataset.id} needs a name`);
      assert.ok(
        dataset.description.trim().length > 0,
        `${dataset.id} needs a description`,
      );
      assert.ok(
        dataset.attribution.trim().length > 0,
        `${dataset.id} needs attribution`,
      );
    }
  });

  it("uses only https endpoints (CSP/MapLibre safe)", () => {
    for (const dataset of NORWEGIAN_DATASETS) {
      const url =
        dataset.source.type === "wms"
          ? dataset.source.endpoint
          : dataset.source.url;
      assert.match(url, /^https:\/\//, `${dataset.id} must be https`);
    }
  });

  it("covers the requested themes (lidar, flood, noise, mobility, basemap)", () => {
    const categories = new Set(NORWEGIAN_DATASETS.map((d) => d.category));
    for (const expected of [
      "basemap",
      "lidar",
      "flood",
      "noise",
      "mobility",
    ]) {
      assert.ok(categories.has(expected as never), `missing ${expected}`);
    }
  });

  it("groups datasets by category without dropping any", () => {
    const groups = getNorwegianDatasetsByCategory();
    const total = groups.reduce((sum, g) => sum + g.datasets.length, 0);
    assert.equal(total, NORWEGIAN_DATASETS.length);
  });

  it("exposes Oslo and Kristiansand with valid bounds", () => {
    const ids = NORWEGIAN_CITIES.map((c) => c.id).sort();
    assert.deepEqual(ids, ["kristiansand", "oslo"]);
    for (const city of NORWEGIAN_CITIES) {
      const [w, s, e, n] = city.bounds;
      assert.ok(w < e && s < n, `${city.id} bounds must be ordered`);
      assert.ok(w > 4 && e < 32 && s > 57 && n < 72, `${city.id} within Norway`);
    }
  });
});

describe("buildNorwegianWmsTileUrl", () => {
  it("builds a tiled WMS 1.1.1 GetMap template in EPSG:3857", () => {
    const url = buildNorwegianWmsTileUrl({
      type: "wms",
      endpoint: "https://example.com/wms",
      layers: "NHM_DTM_25833",
    });
    assert.match(url, /REQUEST=GetMap/);
    assert.match(url, /SRS=EPSG%3A3857/);
    assert.match(url, /LAYERS=NHM_DTM_25833/);
    // MapLibre substitutes this token per tile; it must stay unencoded.
    assert.ok(url.includes("BBOX={bbox-epsg-3857}"));
    assert.match(url, /TRANSPARENT=TRUE/);
  });

  it("appends with & when the endpoint already has a query string", () => {
    const url = buildNorwegianWmsTileUrl({
      type: "wms",
      endpoint: "https://example.com/ows?map=foo",
      layers: "x",
    });
    assert.ok(url.startsWith("https://example.com/ows?map=foo&SERVICE=WMS"));
  });
});

describe("gbfsStationsToFeatureCollection", () => {
  it("converts GBFS stations to point features and skips invalid coords", () => {
    const fc = gbfsStationsToFeatureCollection({
      data: {
        stations: [
          { station_id: "1", name: "A", lat: 59.91, lon: 10.75, capacity: 30 },
          { station_id: "2", name: "B", lat: null, lon: 10.75 },
          { station_id: "3", name: "C", lat: 58.15, lon: 7.99 },
        ],
      },
    });
    assert.equal(fc.features.length, 2);
    assert.deepEqual(fc.features[0].geometry.coordinates, [10.75, 59.91]);
    assert.equal(fc.features[0].properties?.name, "A");
    assert.equal(fc.features[0].properties?.capacity, 30);
  });

  it("returns an empty collection for malformed payloads", () => {
    assert.equal(gbfsStationsToFeatureCollection({}).features.length, 0);
    assert.equal(gbfsStationsToFeatureCollection(null).features.length, 0);
  });
});

describe("buildNorwegianLayer", () => {
  it("builds an xyz raster layer for basemap datasets", async () => {
    const dataset = NORWEGIAN_DATASETS.find((d) => d.source.type === "xyz")!;
    const layer = await buildNorwegianLayer(dataset);
    assert.equal(layer.type, "xyz");
    assert.equal(layer.source.type, "raster");
    assert.equal(layer.metadata.norwegianDatasetId, dataset.id);
    assert.ok(Array.isArray(layer.source.tiles));
  });

  it("builds a wms raster layer for thematic datasets", async () => {
    const dataset = NORWEGIAN_DATASETS.find((d) => d.source.type === "wms")!;
    const layer = await buildNorwegianLayer(dataset);
    assert.equal(layer.type, "wms");
    assert.equal(layer.source.type, "raster");
    assert.match((layer.source.tiles as string[])[0], /REQUEST=GetMap/);
  });
});
