import { useCallback, useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import { Layers, LocateFixed, Map as MapIcon, Moon, Satellite, ShieldAlert, Sun, X } from "lucide-react";
import { api } from "@/api/client";
import type { PlaceSearchResult, RegionSearchResult } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { UnifiedSearchBar } from "@/features/search/UnifiedSearchBar";
import { StatusBadge, UrgencyBadge, formatArea } from "@/components/ui/Badges";
import {
  checkLocalPMTilesAvailable,
  ensurePMTilesProtocol,
  resolveBasemapStyle,
  type BasemapMode,
} from "./mapStyles";

interface InspectorItem {
  kind: "report" | "area" | "poi" | "region";
  props: Record<string, unknown>;
}

interface MonitoringMapProps {
  onOpenReport?: (id: string) => void;
  onOpenArea?: (id: string) => void;
  onQuickCreateReport?: (lat: number, lng: number) => void;
  onQuickCreateArea?: () => void;
  refreshSignal?: number;
}

const INDONESIA_CENTER: [number, number] = [117.5, -2.4];

export function MonitoringMap({
  onOpenReport,
  onOpenArea,
  onQuickCreateReport,
  onQuickCreateArea,
  refreshSignal = 0,
}: MonitoringMapProps) {
  const { user, appConfig } = useAuth();
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const cameraRef = useRef<{ center: [number, number]; zoom: number }>({
    center: INDONESIA_CENTER,
    zoom: 4.5,
  });
  const selectedRegionGeoJSONRef = useRef<GeoJSON.Feature | null>(null);
  const initialFitDoneRef = useRef(false);

  const [pmtilesReady, setPmtilesReady] = useState<boolean | null>(null);
  const [usesAdminFallback, setUsesAdminFallback] = useState(false);
  const [basemapMode, setBasemapMode] = useState<BasemapMode>("light");
  const [metric, setMetric] = useState<"reports" | "areas">("reports");
  const [showChoropleth, setShowChoropleth] = useState(true);
  const [showReports, setShowReports] = useState(true);
  const [showAreas, setShowAreas] = useState(true);
  const [showPOIs, setShowPOIs] = useState(true);
  const [layersOpen, setLayersOpen] = useState(false);
  const [cursorCoords, setCursorCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [mapCenter, setMapCenter] = useState<{ lat: number; lng: number }>({
    lat: INDONESIA_CENTER[1],
    lng: INDONESIA_CENTER[0],
  });
  const [inspector, setInspector] = useState<InspectorItem | null>(null);

  const satelliteEnabled = Boolean(appConfig.satellite_tile_url || appConfig.basemap_online_fallback);

  useEffect(() => {
    ensurePMTilesProtocol();
    checkLocalPMTilesAvailable().then(setPmtilesReady);
  }, []);

  const attachDynamicLayers = useCallback(
    (map: maplibregl.Map, adminFallback: boolean) => {
      const origin = window.location.origin;
      const isDarkStyle = basemapMode === "dark" || basemapMode === "satellite";

      // 1. Administrative regions choropleth MVT
      if (!map.getSource("mvt-regions")) {
        map.addSource("mvt-regions", {
          type: "vector",
          tiles: [`${origin}/api/v1/tiles/regions/{z}/{x}/{y}?metric=${metric}`],
          minzoom: 2,
          maxzoom: 15,
        });
      }

      if (!map.getLayer("regions-fill")) {
        map.addLayer({
          id: "regions-fill",
          type: "fill",
          source: "mvt-regions",
          "source-layer": "regions",
          layout: { visibility: showChoropleth || adminFallback ? "visible" : "none" },
          paint: {
            "fill-color": [
              "interpolate",
              ["linear"],
              ["coalesce", ["get", "item_count"], 0],
              0,
              adminFallback ? "#f1f5f9" : "rgba(15,118,110,0)",
              1,
              "#99f6e4",
              5,
              "#2dd4bf",
              20,
              "#0d9488",
              50,
              "#115e59",
            ],
            "fill-opacity": adminFallback ? 0.85 : 0.25,
          },
        });
      }

      if (!map.getLayer("regions-outline")) {
        map.addLayer({
          id: "regions-outline",
          type: "line",
          source: "mvt-regions",
          "source-layer": "regions",
          layout: { visibility: showChoropleth || adminFallback ? "visible" : "none" },
          paint: {
            "line-color": isDarkStyle ? "rgba(226,232,240,0.45)" : "rgba(71,85,105,0.45)",
            "line-width": ["interpolate", ["linear"], ["zoom"], 4, 0.7, 12, 1.2],
          },
        });
      }

      // 2. Highlight selected region GeoJSON
      if (!map.getSource("selected-region")) {
        map.addSource("selected-region", {
          type: "geojson",
          data: selectedRegionGeoJSONRef.current ?? { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: "selected-region-fill",
          type: "fill",
          source: "selected-region",
          paint: { "fill-color": "#0f766e", "fill-opacity": 0.14 },
        });
        map.addLayer({
          id: "selected-region-line",
          type: "line",
          source: "selected-region",
          paint: {
            "line-color": basemapMode === "satellite" ? "#2dd4bf" : "#0f766e",
            "line-width": 2.6,
          },
        });
      }

      // 3. Mapped Areas (Land/Region Polygons MVT)
      if (!map.getSource("mvt-areas")) {
        map.addSource("mvt-areas", {
          type: "vector",
          tiles: [`${origin}/api/v1/tiles/areas/{z}/{x}/{y}`],
          minzoom: 5,
          maxzoom: 18,
        });
        map.addLayer({
          id: "areas-fill",
          type: "fill",
          source: "mvt-areas",
          "source-layer": "areas",
          layout: { visibility: showAreas ? "visible" : "none" },
          paint: {
            "fill-color": ["coalesce", ["get", "color_hex"], "#16a34a"],
            "fill-opacity": 0.35,
          },
        });
        map.addLayer({
          id: "areas-line",
          type: "line",
          source: "mvt-areas",
          "source-layer": "areas",
          layout: { visibility: showAreas ? "visible" : "none" },
          paint: {
            "line-color": ["coalesce", ["get", "color_hex"], "#15803d"],
            "line-width": 2.4,
          },
        });
      }

      // 4. Reports (Point MVT)
      if (!map.getSource("mvt-reports")) {
        map.addSource("mvt-reports", {
          type: "vector",
          tiles: [`${origin}/api/v1/tiles/reports/{z}/{x}/{y}`],
          minzoom: 3,
          maxzoom: 18,
        });
        map.addLayer({
          id: "reports-circle",
          type: "circle",
          source: "mvt-reports",
          "source-layer": "reports",
          layout: { visibility: showReports ? "visible" : "none" },
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 5, 12, 8],
            "circle-color": ["coalesce", ["get", "color_hex"], "#ea580c"],
            "circle-stroke-width": 2,
            "circle-stroke-color": "#ffffff",
          },
        });
      }

      // 5. Dense Overture Maps Places POI MVT (z >= 14, zoom-tiered priority)
      if (!map.getSource("mvt-pois")) {
        map.addSource("mvt-pois", {
          type: "vector",
          tiles: [`${origin}/api/v1/tiles/pois/{z}/{x}/{y}`],
          minzoom: 14,
          maxzoom: 18,
        });
        map.addLayer(
          {
            id: "pois-circle",
            type: "circle",
            source: "mvt-pois",
            "source-layer": "pois",
            minzoom: 14,
            layout: { visibility: showPOIs ? "visible" : "none" },
            paint: {
              "circle-radius": ["interpolate", ["linear"], ["zoom"], 14, 3.5, 17, 5.5],
              "circle-color": [
                "match",
                ["get", "category_group"],
                "minimarket",
                "#2563eb",
                "spbu",
                "#ea580c",
                "kesehatan",
                "#dc2626",
                "pendidikan",
                "#7c3aed",
                "ibadah",
                "#059669",
                "pemerintahan",
                "#334155",
                "transportasi",
                "#0f766e",
                "keuangan",
                "#d97706",
                "kuliner",
                "#db2777",
                "#64748b",
              ],
              "circle-stroke-width": 1.4,
              "circle-stroke-color": "#ffffff",
            },
          },
          map.getLayer("reports-circle") ? "reports-circle" : undefined
        );

        // Hanya tambahkan layer teks jika style basemap memiliki glyphs (menghindari crash pada mode Batas Wilayah)
        if (Boolean(map.getStyle()?.glyphs)) {
          map.addLayer(
            {
              id: "pois-label",
              type: "symbol",
              source: "mvt-pois",
              "source-layer": "pois",
              minzoom: 14.5,
              layout: {
                visibility: showPOIs ? "visible" : "none",
                "text-field": ["get", "name"],
                "text-font": ["Noto Sans Regular"],
                "text-size": ["interpolate", ["linear"], ["zoom"], 14.5, 10, 17, 11.5],
                "text-offset": [0, 1.05],
                "text-anchor": "top",
                "text-max-width": 9,
                "text-optional": true,
                "symbol-sort-key": ["coalesce", ["get", "sort_key"], 300],
              },
              paint: {
                "text-color": isDarkStyle ? "#f8fafc" : "#0f172a",
                "text-halo-color": isDarkStyle ? "rgba(11,18,32,0.92)" : "rgba(255,255,255,0.95)",
                "text-halo-width": 1.6,
              },
            },
            map.getLayer("reports-circle") ? "reports-circle" : undefined
          );
        }
      }
    },
    [basemapMode, metric, showAreas, showChoropleth, showPOIs, showReports]
  );

  // Initialize / switch basemap while preserving camera position & zoom
  useEffect(() => {
    if (pmtilesReady === null || !containerRef.current) return;
    let cancelled = false;

    resolveBasemapStyle({
      mode: basemapMode,
      pmtilesAvailable: pmtilesReady,
      onlineFallback: appConfig.basemap_online_fallback,
      satelliteUrl: appConfig.satellite_tile_url,
      satelliteAttribution: appConfig.satellite_attribution,
      basemapVersion: appConfig.basemap_version,
    }).then(({ style, usesAdminFallback: adminFb }) => {
      if (cancelled || !containerRef.current) return;
      setUsesAdminFallback(adminFb);

      const map = new maplibregl.Map({
        container: containerRef.current,
        style,
        center: cameraRef.current.center,
        zoom: cameraRef.current.zoom,
        maxBounds: [
          [90, -15],
          [146, 11],
        ],
        transformRequest: (url) => {
          if (
            url.startsWith(window.location.origin + "/api/") ||
            url.startsWith(window.location.origin + "/basemap/")
          ) {
            return { url, credentials: "include" };
          }
          return { url };
        },
      });
      mapRef.current = map;

      map.addControl(new maplibregl.NavigationControl({ showCompass: true }), "bottom-right");
      map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: "metric" }), "bottom-left");

      map.on("load", () => {
        attachDynamicLayers(map, adminFb);

        if (!initialFitDoneRef.current && user?.assigned_region_code) {
          initialFitDoneRef.current = true;
          api
            .getWilayah(user.assigned_region_code)
            .then((reg) => {
              map.fitBounds(
                [
                  [reg.bbox_min_lng, reg.bbox_min_lat],
                  [reg.bbox_max_lng, reg.bbox_max_lat],
                ],
                { padding: 48, duration: 700, maxZoom: 14 }
              );
            })
            .catch(() => {});
        }
      });

      map.on("mousemove", (e) => {
        setCursorCoords({ lat: e.lngLat.lat, lng: e.lngLat.lng });
      });
      map.on("moveend", () => {
        const c = map.getCenter();
        cameraRef.current = { center: [c.lng, c.lat], zoom: map.getZoom() };
        setMapCenter({ lat: c.lat, lng: c.lng });
      });

      map.on("click", (e) => {
        const existingLayers = ["reports-circle", "areas-fill", "pois-circle", "pois-label", "regions-fill"].filter((id) =>
          Boolean(map.getLayer(id))
        );
        if (existingLayers.length === 0) return;

        const feats = map.queryRenderedFeatures(e.point, { layers: existingLayers });
        const top = feats[0];
        if (!top) {
          setInspector(null);
          return;
        }
        if (top.layer.id === "reports-circle") {
          setInspector({ kind: "report", props: { ...top.properties, lng: e.lngLat.lng, lat: e.lngLat.lat } });
        } else if (top.layer.id === "areas-fill") {
          setInspector({ kind: "area", props: { ...top.properties } });
        } else if (top.layer.id === "pois-circle" || top.layer.id === "pois-label") {
          const coords =
            top.geometry.type === "Point" && Array.isArray(top.geometry.coordinates)
              ? { lng: Number(top.geometry.coordinates[0]), lat: Number(top.geometry.coordinates[1]) }
              : { lng: e.lngLat.lng, lat: e.lngLat.lat };
          setInspector({ kind: "poi", props: { ...top.properties, ...coords } });
        } else if (top.layer.id === "regions-fill") {
          setInspector({ kind: "region", props: { ...top.properties } });
        }
      });
    });

    return () => {
      cancelled = true;
      markerRef.current?.remove();
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pmtilesReady, basemapMode, appConfig.satellite_tile_url, appConfig.basemap_online_fallback]);

  // Update MVT source metric & SSE refresh without full map rebuild
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const origin = window.location.origin;
    const cacheBust = refreshSignal > 0 ? `&v=${refreshSignal}` : "";

    const regSrc = map.getSource("mvt-regions") as maplibregl.VectorTileSource | undefined;
    regSrc?.setTiles([`${origin}/api/v1/tiles/regions/{z}/{x}/{y}?metric=${metric}${cacheBust}`]);

    const repSrc = map.getSource("mvt-reports") as maplibregl.VectorTileSource | undefined;
    repSrc?.setTiles([`${origin}/api/v1/tiles/reports/{z}/{x}/{y}${refreshSignal > 0 ? `?v=${refreshSignal}` : ""}`]);

    const areaSrc = map.getSource("mvt-areas") as maplibregl.VectorTileSource | undefined;
    areaSrc?.setTiles([`${origin}/api/v1/tiles/areas/{z}/{x}/{y}${refreshSignal > 0 ? `?v=${refreshSignal}` : ""}`]);
  }, [metric, refreshSignal]);

  // Toggle layer visibility smoothly
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const regVis = showChoropleth || usesAdminFallback ? "visible" : "none";
    if (map.getLayer("regions-fill")) map.setLayoutProperty("regions-fill", "visibility", regVis);
    if (map.getLayer("regions-outline")) map.setLayoutProperty("regions-outline", "visibility", regVis);
    if (map.getLayer("reports-circle")) map.setLayoutProperty("reports-circle", "visibility", showReports ? "visible" : "none");
    if (map.getLayer("areas-fill")) map.setLayoutProperty("areas-fill", "visibility", showAreas ? "visible" : "none");
    if (map.getLayer("areas-line")) map.setLayoutProperty("areas-line", "visibility", showAreas ? "visible" : "none");
    if (map.getLayer("pois-circle")) map.setLayoutProperty("pois-circle", "visibility", showPOIs ? "visible" : "none");
    if (map.getLayer("pois-label")) map.setLayoutProperty("pois-label", "visibility", showPOIs ? "visible" : "none");
  }, [showChoropleth, showReports, showAreas, showPOIs, usesAdminFallback]);

  const handleSelectRegion = async (reg: RegionSearchResult) => {
    const map = mapRef.current;
    if (!map) return;
    map.fitBounds(
      [
        [reg.bbox[0], reg.bbox[1]],
        [reg.bbox[2], reg.bbox[3]],
      ],
      { padding: 52, duration: 750, maxZoom: 15 }
    );
    try {
      const geojson = await api.getWilayahGeoJSON(reg.code);
      selectedRegionGeoJSONRef.current = geojson;
      const src = map.getSource("selected-region") as maplibregl.GeoJSONSource | undefined;
      src?.setData(geojson);
    } catch {
      // ignore
    }
  };

  const handleSelectPlace = (place: PlaceSearchResult) => {
    const map = mapRef.current;
    if (!map) return;
    map.flyTo({ center: [place.lng, place.lat], zoom: 17, duration: 800 });
    markerRef.current?.remove();
    markerRef.current = new maplibregl.Marker({ color: "#0f766e" })
      .setLngLat([place.lng, place.lat])
      .setPopup(new maplibregl.Popup({ offset: 18 }).setText(place.display_name))
      .addTo(map)
      .togglePopup();
  };

  const handleLocateMe = () => {
    if (!navigator.geolocation || !mapRef.current) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { longitude, latitude } = pos.coords;
        mapRef.current?.flyTo({ center: [longitude, latitude], zoom: 16, duration: 800 });
        markerRef.current?.remove();
        markerRef.current = new maplibregl.Marker({ color: "#0f766e" })
          .setLngLat([longitude, latitude])
          .addTo(mapRef.current!);
      },
      () => {},
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div ref={containerRef} className="h-full w-full" aria-label="Peta Monitoring Seluruh Indonesia" />

      {/* Floating Search Bar (Top-Left) */}
      <div className="pointer-events-none absolute top-3 left-3 right-36 sm:right-auto z-20 flex flex-col gap-2 sm:w-96">
        <div className="pointer-events-auto">
          <UnifiedSearchBar
            mapCenter={mapCenter}
            onSelectRegion={handleSelectRegion}
            onSelectPlace={handleSelectPlace}
          />
        </div>
        {usesAdminFallback && basemapMode !== "admin" && (
          <div className="pointer-events-auto glass-panel inline-flex items-center gap-2 rounded-lg border border-[var(--border-default)] px-2.5 py-1.5 text-[11px] text-[var(--fg-secondary)] shadow-sm">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
            <span>
              Mode offline batas wilayah · jalankan{" "}
              <code className="font-mono-tabular font-semibold">make bootstrap-pmtiles</code> untuk jalan/POI lokal.
            </span>
          </div>
        )}
      </div>

      {/* Floating Controls (Top-Right): Quick Satellite Toggle + Locate + Layers */}
      <div className="absolute top-3 right-3 z-20 flex flex-col items-end gap-2">
        <div className="flex items-center gap-1.5">
          {satelliteEnabled && (
            <button
              type="button"
              onClick={() => setBasemapMode((m) => (m === "satellite" ? "light" : "satellite"))}
              title={basemapMode === "satellite" ? "Kembali ke Peta Terang" : "Buka Mode Satelit Hybrid"}
              aria-label="Ganti Peta Satelit Hybrid"
              className={`glass-panel flex h-11 px-2.5 sm:px-3 items-center gap-1.5 rounded-xl border text-xs font-semibold shadow-md cursor-pointer ${
                basemapMode === "satellite"
                  ? "border-[var(--accent)] text-[var(--accent)]"
                  : "border-[var(--border-default)] text-[var(--fg-primary)] hover:border-[var(--accent)]"
              }`}
            >
              <Satellite className="h-4 w-4 shrink-0" />
              <span className="hidden sm:inline">{basemapMode === "satellite" ? "Satelit Hybrid" : "Satelit"}</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleLocateMe}
            title="Lokasi GPS Saya"
            aria-label="Pusatkan ke lokasi GPS saya"
            className="glass-panel flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--border-default)] text-[var(--fg-primary)] shadow-md hover:border-[var(--accent)] cursor-pointer"
          >
            <LocateFixed className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => setLayersOpen((v) => !v)}
            title="Pengaturan Layer & Basemap"
            aria-label="Buka pengaturan layer peta"
            aria-expanded={layersOpen}
            className="glass-panel flex h-11 px-2.5 sm:px-3 items-center gap-1.5 rounded-xl border border-[var(--border-default)] text-sm font-medium text-[var(--fg-primary)] shadow-md hover:border-[var(--accent)] cursor-pointer"
          >
            <Layers className="h-4 w-4 text-[var(--accent)]" />
            <span className="hidden sm:inline">Layer</span>
          </button>
        </div>

        {layersOpen && (
          <div className="w-72 rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-3.5 shadow-xl space-y-3 text-sm">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--fg-muted)] mb-1.5">
                Tampilan Peta (Basemap)
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setBasemapMode("light")}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium cursor-pointer ${
                    basemapMode === "light"
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "border-[var(--border-default)] text-[var(--fg-secondary)]"
                  }`}
                >
                  <Sun className="h-4 w-4 shrink-0" />
                  <span>Terang (Jalan/POI)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setBasemapMode("dark")}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium cursor-pointer ${
                    basemapMode === "dark"
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "border-[var(--border-default)] text-[var(--fg-secondary)]"
                  }`}
                >
                  <Moon className="h-4 w-4 shrink-0" />
                  <span>Gelap</span>
                </button>
                <button
                  type="button"
                  disabled={!satelliteEnabled}
                  onClick={() => setBasemapMode("satellite")}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium disabled:opacity-40 cursor-pointer ${
                    basemapMode === "satellite"
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "border-[var(--border-default)] text-[var(--fg-secondary)]"
                  }`}
                >
                  <Satellite className="h-4 w-4 shrink-0" />
                  <span>Satelit Hybrid</span>
                </button>
                <button
                  type="button"
                  onClick={() => setBasemapMode("admin")}
                  className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium cursor-pointer ${
                    basemapMode === "admin"
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "border-[var(--border-default)] text-[var(--fg-secondary)]"
                  }`}
                >
                  <MapIcon className="h-4 w-4 shrink-0" />
                  <span>Batas Wilayah</span>
                </button>
              </div>
            </div>

            <div className="border-t border-[var(--border-default)] pt-2.5 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--fg-muted)]">
                Layer Monitoring
              </div>
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span>Choropleth Wilayah</span>
                <input
                  type="checkbox"
                  checked={showChoropleth}
                  onChange={(e) => setShowChoropleth(e.target.checked)}
                  className="accent-[var(--accent)] h-4 w-4"
                />
              </label>
              {showChoropleth && (
                <div className="grid grid-cols-2 gap-1 rounded-lg bg-[var(--bg-subtle)] p-1 text-xs">
                  <button
                    type="button"
                    onClick={() => setMetric("reports")}
                    className={`rounded-md py-1 font-medium cursor-pointer ${
                      metric === "reports"
                        ? "bg-[var(--bg-surface)] text-[var(--fg-primary)] shadow-xs"
                        : "text-[var(--fg-muted)]"
                    }`}
                  >
                    Jml Laporan
                  </button>
                  <button
                    type="button"
                    onClick={() => setMetric("areas")}
                    className={`rounded-md py-1 font-medium cursor-pointer ${
                      metric === "areas"
                        ? "bg-[var(--bg-surface)] text-[var(--fg-primary)] shadow-xs"
                        : "text-[var(--fg-muted)]"
                    }`}
                  >
                    Jml Bidang
                  </button>
                </div>
              )}
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span>Titik Pelaporan</span>
                <input
                  type="checkbox"
                  checked={showReports}
                  onChange={(e) => setShowReports(e.target.checked)}
                  className="accent-[var(--accent)] h-4 w-4"
                />
              </label>
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span>Poligon Bidang Tanah</span>
                <input
                  type="checkbox"
                  checked={showAreas}
                  onChange={(e) => setShowAreas(e.target.checked)}
                  className="accent-[var(--accent)] h-4 w-4"
                />
              </label>
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span>POI & Patokan (Overture)</span>
                <input
                  type="checkbox"
                  checked={showPOIs}
                  onChange={(e) => setShowPOIs(e.target.checked)}
                  className="accent-[var(--accent)] h-4 w-4"
                />
              </label>
            </div>
          </div>
        )}
      </div>

      {/* Quick Field Action Buttons (Bottom-Center / Mobile Friendly) */}
      {(onQuickCreateReport || onQuickCreateArea) && (
        <div className="absolute bottom-16 left-3 sm:bottom-5 sm:left-1/2 sm:-translate-x-1/2 z-20 flex items-center gap-2">
          {onQuickCreateReport && (
            <button
              type="button"
              onClick={() => onQuickCreateReport(mapCenter.lat, mapCenter.lng)}
              className="h-11 px-3.5 sm:px-4 rounded-full bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] text-xs sm:text-sm font-medium shadow-lg cursor-pointer whitespace-nowrap"
            >
              + Laporan
            </button>
          )}
          {onQuickCreateArea && (
            <button
              type="button"
              onClick={onQuickCreateArea}
              className="glass-panel h-11 px-3.5 sm:px-4 rounded-full border border-[var(--border-strong)] text-[var(--fg-primary)] text-xs sm:text-sm font-medium shadow-lg hover:border-[var(--accent)] cursor-pointer whitespace-nowrap"
            >
              + Petakan Tanah
            </button>
          )}
        </div>
      )}

      {/* Cursor Coordinate Readout */}
      {cursorCoords && (
        <div className="hidden sm:block pointer-events-none absolute bottom-3 left-36 z-10 glass-panel rounded-lg border border-[var(--border-default)] px-2.5 py-1 text-[11px] font-mono-tabular text-[var(--fg-secondary)]">
          {cursorCoords.lat.toFixed(6)}, {cursorCoords.lng.toFixed(6)}
        </div>
      )}

      {/* Contextual Feature Inspector */}
      {inspector && (
        <aside className="absolute bottom-16 sm:bottom-5 right-3 sm:right-14 z-30 w-[calc(100%-1.5rem)] sm:w-80 rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] p-4 shadow-2xl">
          <div className="flex items-start justify-between gap-2 mb-2">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--fg-muted)]">
                {inspector.kind === "report"
                  ? "Titik Laporan"
                  : inspector.kind === "area"
                    ? "Bidang Pemetaan Tanah"
                    : inspector.kind === "poi"
                      ? `POI · ${String(inspector.props.category_label ?? "Lokasi")}`
                      : "Wilayah Administratif"}
              </div>
              <h3 className="text-sm font-semibold text-[var(--fg-primary)] mt-0.5">
                {String(inspector.props.title || inspector.props.name || "-")}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setInspector(null)}
              aria-label="Tutup panel info"
              className="p-1 rounded-lg text-[var(--fg-muted)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {inspector.kind === "report" && (
            <div className="space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge status={String(inspector.props.status ?? "")} />
                <UrgencyBadge urgency={String(inspector.props.urgency ?? "")} />
              </div>
              <div className="text-[var(--fg-secondary)]">
                Kode: <span className="font-mono-tabular font-medium">{String(inspector.props.report_code ?? "")}</span>
                {" · "}
                {String(inspector.props.category_name ?? "")}
              </div>
              {onOpenReport && Boolean(inspector.props.id) && (
                <button
                  type="button"
                  onClick={() => onOpenReport(String(inspector.props.id))}
                  className="w-full h-9 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] font-medium cursor-pointer"
                >
                  Lihat Detail & Verifikasi
                </button>
              )}
            </div>
          )}

          {inspector.kind === "area" && (
            <div className="space-y-2.5 text-xs">
              <div className="flex items-center gap-2">
                <StatusBadge status={String(inspector.props.status ?? "")} />
                <span className="font-mono-tabular font-semibold text-[var(--fg-primary)]">
                  {formatArea(Number(inspector.props.area_m2 ?? 0))}
                </span>
              </div>
              <div className="text-[var(--fg-secondary)]">
                Kode: <span className="font-mono-tabular font-medium">{String(inspector.props.area_code ?? "")}</span>
                {" · "}
                {String(inspector.props.category_name ?? "")}
              </div>
              {onOpenArea && Boolean(inspector.props.id) && (
                <button
                  type="button"
                  onClick={() => onOpenArea(String(inspector.props.id))}
                  className="w-full h-9 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] font-medium cursor-pointer"
                >
                  Lihat Detail Bidang
                </button>
              )}
            </div>
          )}

          {inspector.kind === "poi" && (
            <div className="space-y-2.5 text-xs">
              {(Boolean(inspector.props.address) || Boolean(inspector.props.locality)) && (
                <div className="text-[var(--fg-secondary)]">
                  {[inspector.props.address, inspector.props.locality].filter(Boolean).map(String).join(", ")}
                </div>
              )}
              <div className="flex items-center justify-between text-[11px] text-[var(--fg-muted)] font-mono-tabular">
                <span>
                  {Number(inspector.props.lat ?? 0).toFixed(6)}, {Number(inspector.props.lng ?? 0).toFixed(6)}
                </span>
                {Number(inspector.props.confidence ?? 0) > 0 && (
                  <span>Akurasi {Math.round(Number(inspector.props.confidence) * 100)}%</span>
                )}
              </div>
              {onQuickCreateReport && (
                <button
                  type="button"
                  onClick={() => {
                    const lat = Number(inspector.props.lat ?? mapCenter.lat);
                    const lng = Number(inspector.props.lng ?? mapCenter.lng);
                    setInspector(null);
                    onQuickCreateReport(lat, lng);
                  }}
                  className="w-full h-9 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] font-medium cursor-pointer"
                >
                  + Buat Laporan di Lokasi Ini
                </button>
              )}
            </div>
          )}

          {inspector.kind === "region" && (
            <div className="space-y-1.5 text-xs text-[var(--fg-secondary)]">
              <div className="font-mono-tabular text-[var(--fg-muted)]">
                Kode Kemendagri: {String(inspector.props.code ?? "-")}
              </div>
              <div>{String(inspector.props.full_name ?? "")}</div>
              <div className="pt-1 flex items-center justify-between font-medium text-[var(--fg-primary)]">
                <span>{metric === "reports" ? "Total Laporan:" : "Total Bidang Tanah:"}</span>
                <span className="font-mono-tabular">{Number(inspector.props.item_count ?? 0)}</span>
              </div>
              {metric === "areas" && (
                <div className="flex items-center justify-between text-[var(--fg-secondary)]">
                  <span>Total Luas:</span>
                  <span className="font-mono-tabular">{Number(inspector.props.total_area_ha ?? 0)} ha</span>
                </div>
              )}
            </div>
          )}
        </aside>
      )}
    </div>
  );
}
