import maplibregl, { type LayerSpecification, type StyleSpecification } from "maplibre-gl";
import { Protocol } from "pmtiles";
import { layers, namedFlavor } from "@protomaps/basemaps";

export type BasemapMode = "light" | "dark" | "satellite" | "admin";

const OPENFREEMAP_LIGHT_URL = "https://tiles.openfreemap.org/styles/liberty";
const OPENFREEMAP_DARK_URL = "https://tiles.openfreemap.org/styles/dark";
const DEFAULT_SATELLITE_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
const DEFAULT_SATELLITE_ATTR = "© Esri, Maxar, Earthstar Geographics";

let protocolRegistered = false;
let pmtilesAvailabilityPromise: Promise<boolean> | null = null;
let cachedLibertyStylePromise: Promise<StyleSpecification | null> | null = null;

export function ensurePMTilesProtocol() {
  if (protocolRegistered) return;
  const protocol = new Protocol();
  maplibregl.addProtocol("pmtiles", protocol.tile);
  protocolRegistered = true;
}

export function checkLocalPMTilesAvailable(): Promise<boolean> {
  if (!pmtilesAvailabilityPromise) {
    pmtilesAvailabilityPromise = fetch("/basemap/indonesia.pmtiles", {
      method: "HEAD",
      credentials: "include",
    })
      .then((res) => res.ok)
      .catch(() => false);
  }
  return pmtilesAvailabilityPromise;
}

async function fetchOpenFreeMapLiberty(): Promise<StyleSpecification | null> {
  if (!cachedLibertyStylePromise) {
    cachedLibertyStylePromise = fetch(OPENFREEMAP_LIGHT_URL)
      .then((res) => (res.ok ? (res.json() as Promise<StyleSpecification>) : null))
      .catch(() => null);
  }
  return cachedLibertyStylePromise;
}

// Custom enhancement layers over self-hosted Protomaps PMTiles for Indonesian tolls, rivers, and POIs
function buildProtomapsEnhancementLayers(isDark: boolean): LayerSpecification[] {
  const textColor = isDark ? "#f8fafc" : "#0f172a";
  const haloColor = isDark ? "rgba(11,18,32,0.9)" : "rgba(255,255,255,0.92)";

  return [
    {
      id: "id-toll-highlight",
      type: "line",
      source: "protomaps",
      "source-layer": "roads",
      filter: ["in", ["get", "kind_detail"], ["literal", ["motorway", "motorway_link"]]],
      paint: {
        "line-color": isDark ? "#f59e0b" : "#ea580c",
        "line-width": ["interpolate", ["linear"], ["zoom"], 6, 1.5, 14, 4.5],
        "line-opacity": 0.9,
      },
    },
    {
      id: "id-poi-landmark-dots",
      type: "circle",
      source: "protomaps",
      "source-layer": "pois",
      minzoom: 14,
      filter: [
        "in",
        ["get", "kind"],
        [
          "literal",
          [
            "convenience",
            "supermarket",
            "school",
            "university",
            "hospital",
            "clinic",
            "fuel",
            "place_of_worship",
            "station",
          ],
        ],
      ],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 14, 3.5, 17, 5.5],
        "circle-color": [
          "match",
          ["get", "kind"],
          ["convenience", "supermarket"],
          "#2563eb",
          ["school", "university"],
          "#7c3aed",
          ["hospital", "clinic"],
          "#dc2626",
          "fuel",
          "#ea580c",
          "place_of_worship",
          "#059669",
          "#0f766e",
        ],
        "circle-stroke-width": 1.5,
        "circle-stroke-color": "#ffffff",
      },
    },
    {
      id: "id-poi-landmark-labels",
      type: "symbol",
      source: "protomaps",
      "source-layer": "pois",
      minzoom: 14.5,
      filter: [
        "in",
        ["get", "kind"],
        [
          "literal",
          [
            "convenience",
            "supermarket",
            "school",
            "university",
            "hospital",
            "clinic",
            "fuel",
            "place_of_worship",
            "station",
          ],
        ],
      ],
      layout: {
        "text-field": ["coalesce", ["get", "name:id"], ["get", "name"]],
        "text-font": ["Noto Sans Regular"],
        "text-size": 11,
        "text-offset": [0, 1.1],
        "text-anchor": "top",
        "text-optional": true,
      },
      paint: {
        "text-color": textColor,
        "text-halo-color": haloColor,
        "text-halo-width": 1.5,
      },
    },
  ];
}

// Builds a Google-Maps-style Satellite Hybrid overlay (translucent roads, tolls, rivers, labels, and POIs over satellite imagery)
function buildOpenFreeMapHybridOverlay(
  liberty: StyleSpecification,
  satelliteUrl: string,
  satelliteAttribution: string
): StyleSpecification {
  const overlayLayers: LayerSpecification[] = [];

  for (const layer of liberty.layers) {
    const srcLayer = "source-layer" in layer ? layer["source-layer"] : undefined;

    // 1. Waterways / Rivers (clear translucent sky-blue lines over satellite imagery)
    if (layer.type === "line" && srcLayer === "waterway") {
      overlayLayers.push({
        ...layer,
        paint: {
          ...(layer.paint ?? {}),
          "line-color": "#38bdf8",
          "line-opacity": 0.72,
        },
      });
      continue;
    }

    // 2. Roads, Highways, & Toll Roads (clean translucent network without opaque fills)
    if (layer.type === "line" && srcLayer === "transportation") {
      const idLow = layer.id.toLowerCase();
      if (idLow.includes("casing") || idLow.includes("tunnel") || idLow.includes("path")) {
        continue;
      }
      const isMotorway = idLow.includes("motorway") || idLow.includes("trunk");
      overlayLayers.push({
        ...layer,
        paint: {
          ...(layer.paint ?? {}),
          "line-color": isMotorway ? "#fb923c" : "rgba(255, 255, 255, 0.75)",
          "line-opacity": isMotorway ? 0.92 : 0.65,
        },
      });
      continue;
    }

    // 3. All Symbol Labels & POIs (streets, tolls, rivers, cities, minimarkets, schools, hospitals)
    if (layer.type === "symbol") {
      overlayLayers.push({
        ...layer,
        paint: {
          ...(layer.paint ?? {}),
          "text-color": "#ffffff",
          "text-halo-color": "rgba(15, 23, 42, 0.92)",
          "text-halo-width": 1.6,
        },
      });
    }
  }

  return {
    version: 8,
    glyphs: liberty.glyphs,
    sprite: liberty.sprite,
    sources: {
      ...liberty.sources,
      satellite: {
        type: "raster",
        tiles: [satelliteUrl],
        tileSize: 256,
        maxzoom: 19,
        attribution: satelliteAttribution,
      },
    },
    layers: [
      {
        id: "satellite-imagery",
        type: "raster",
        source: "satellite",
      },
      ...overlayLayers,
    ],
  };
}

export async function resolveBasemapStyle(opts: {
  mode: BasemapMode;
  pmtilesAvailable: boolean;
  onlineFallback: boolean;
  satelliteUrl?: string;
  satelliteAttribution?: string;
  basemapVersion?: string;
}): Promise<{ style: StyleSpecification | string; usesAdminFallback: boolean }> {
  const origin = window.location.origin;
  const satUrl = opts.satelliteUrl || (opts.onlineFallback ? DEFAULT_SATELLITE_URL : "");
  const satAttr = opts.satelliteAttribution || DEFAULT_SATELLITE_ATTR;
  const pmtilesSuffix = opts.basemapVersion ? `?v=${encodeURIComponent(opts.basemapVersion)}` : "";

  // Mode 4: Admin choropleth minimalist canvas
  if (opts.mode === "admin") {
    return {
      usesAdminFallback: true,
      style: {
        version: 8,
        sources: {},
        layers: [
          {
            id: "background-ocean",
            type: "background",
            paint: { "background-color": "#dbeafe" },
          },
        ],
      },
    };
  }

  // Mode 3: Satellite Hybrid (High-Res Satellite Imagery + Roads/Tolls/Rivers/POI Labels Overlay)
  if (opts.mode === "satellite" && satUrl) {
    if (opts.pmtilesAvailable) {
      const hybridLabels = layers("protomaps", namedFlavor("dark"), { labelsOnly: true, lang: "id" });
      return {
        usesAdminFallback: false,
        style: {
          version: 8,
          glyphs: `${origin}/basemap/fonts/{fontstack}/{range}.pbf`,
          sprite: `${origin}/basemap/sprites/v4/dark`,
          sources: {
            satellite: {
              type: "raster",
              tiles: [satUrl],
              tileSize: 256,
              maxzoom: 19,
              attribution: satAttr,
            },
            protomaps: {
              type: "vector",
              url: `pmtiles://${origin}/basemap/indonesia.pmtiles${pmtilesSuffix}`,
              attribution: "© OpenStreetMap · Protomaps",
            },
          },
          layers: [
            { id: "satellite-imagery", type: "raster", source: "satellite" },
            {
              id: "hybrid-rivers",
              type: "line",
              source: "protomaps",
              "source-layer": "physical_line",
              paint: { "line-color": "#38bdf8", "line-width": 1.6, "line-opacity": 0.72 },
            },
            {
              id: "hybrid-roads",
              type: "line",
              source: "protomaps",
              "source-layer": "roads",
              paint: {
                "line-color": [
                  "match",
                  ["get", "kind_detail"],
                  ["motorway", "motorway_link", "trunk"],
                  "#fb923c",
                  "rgba(255,255,255,0.7)",
                ],
                "line-width": ["interpolate", ["linear"], ["zoom"], 8, 0.9, 15, 2.8],
                "line-opacity": 0.8,
              },
            },
            ...hybridLabels,
            ...buildProtomapsEnhancementLayers(true).filter((l) => l.id !== "id-toll-highlight"),
          ],
        },
      };
    }

    if (opts.onlineFallback) {
      const liberty = await fetchOpenFreeMapLiberty();
      if (liberty) {
        return {
          usesAdminFallback: false,
          style: buildOpenFreeMapHybridOverlay(liberty, satUrl, satAttr),
        };
      }
    }

    return {
      usesAdminFallback: false,
      style: {
        version: 8,
        sources: {
          satellite: {
            type: "raster",
            tiles: [satUrl],
            tileSize: 256,
            maxzoom: 19,
            attribution: satAttr,
          },
        },
        layers: [{ id: "satellite-imagery", type: "raster", source: "satellite" }],
      },
    };
  }

  // Mode 1 & 2: Light / Dark Vector Map (Local PMTiles first -> OpenFreeMap fallback -> Local Admin fallback)
  const isDark = opts.mode === "dark";
  if (opts.pmtilesAvailable) {
    const flavorName = isDark ? "dark" : "light";
    return {
      usesAdminFallback: false,
      style: {
        version: 8,
        glyphs: `${origin}/basemap/fonts/{fontstack}/{range}.pbf`,
        sprite: `${origin}/basemap/sprites/v4/${flavorName}`,
        sources: {
          protomaps: {
            type: "vector",
            url: `pmtiles://${origin}/basemap/indonesia.pmtiles${pmtilesSuffix}`,
            attribution: '© <a href="https://openstreetmap.org">OpenStreetMap</a> · Protomaps',
          },
        },
        layers: [
          ...layers("protomaps", namedFlavor(flavorName), { lang: "id" }),
          ...buildProtomapsEnhancementLayers(isDark),
        ],
      },
    };
  }

  if (opts.onlineFallback) {
    return {
      usesAdminFallback: false,
      style: isDark ? OPENFREEMAP_DARK_URL : OPENFREEMAP_LIGHT_URL,
    };
  }

  return {
    usesAdminFallback: true,
    style: {
      version: 8,
      sources: {},
      layers: [
        {
          id: "background-ocean",
          type: "background",
          paint: { "background-color": isDark ? "#0c1a2e" : "#dbeafe" },
        },
      ],
    },
  };
}
