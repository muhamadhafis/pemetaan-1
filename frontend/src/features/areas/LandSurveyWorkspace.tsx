import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import maplibregl from "maplibre-gl";
import { TerraDraw, TerraDrawPolygonMode, TerraDrawSelectMode } from "terra-draw";
import { TerraDrawMapLibreGLAdapter } from "terra-draw-maplibre-gl-adapter";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Compass,
  Crosshair,
  Footprints,
  Pencil,
  Play,
  RotateCcw,
  Satellite,
  Save,
  Send,
  ShieldCheck,
  Square,
  Target,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { api, ApiError } from "@/api/client";
import type { GeometryValidationResult } from "@/api/types";
import { useAuth } from "@/auth/AuthContext";
import { formatArea } from "@/components/ui/Badges";
import {
  CALIBRATION_PRESETS,
  CalibrationEngine,
  computeBenchmarkOffset,
  computeWeightedPatok,
  type CalibrationPresetKey,
  type CalibrationState,
  type GpsSample,
} from "@/gps/calibration";
import { clearAreaDraft, loadAreaDraft, saveAreaDraft, type AreaSurveyDraft } from "@/gps/draftStore";
import {
  closeRing,
  extractOuterRing,
  haversineMeters,
  pointsToGeoJSONPolygon,
  polygonAreaM2,
  polygonPerimeterMeters,
  simplifyPointsMeters,
  type LngLat,
} from "@/gps/geodesy";
import { KalmanFilter2D } from "@/gps/kalman";
import { parseSurveyText } from "@/gps/parsers";
import { compressPhotoForUpload, type CompressedPhotoResult } from "@/gps/photoCompress";
import { WakeLockManager } from "@/gps/wakeLock";
import {
  checkLocalPMTilesAvailable,
  ensurePMTilesProtocol,
  resolveBasemapStyle,
  type BasemapMode,
} from "@/map/mapStyles";

interface LandSurveyWorkspaceProps {
  onClose: () => void;
  onSaved: (areaId: string) => void;
}

type SurveyMode = "patok" | "walk" | "edit";

export function LandSurveyWorkspace({ onClose, onSaved }: LandSurveyWorkspaceProps) {
  const { user, appConfig } = useAuth();
  const qc = useQueryClient();

  const catsQ = useQuery({
    queryKey: ["categories", "mapped_area"],
    queryFn: () => api.listCategories("mapped_area"),
  });

  // Map & TerraDraw refs
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const drawRef = useRef<TerraDraw | null>(null);
  const syncingDrawRef = useRef(false);
  const cameraRef = useRef<{ center: [number, number]; zoom: number }>({
    center: [106.827153, -6.175392],
    zoom: 15,
  });

  // GPS engine refs
  const calibEngineRef = useRef(new CalibrationEngine("precise"));
  const kalmanRef = useRef(new KalmanFilter2D());
  const wakeLockRef = useRef(new WakeLockManager());
  const watchIdRef = useRef<number | null>(null);
  const patokBufferRef = useRef<GpsSample[]>([]);
  const patokCollectingRef = useRef(false);
  const walkActiveRef = useRef(false);
  const lastRecordedVertexRef = useRef<LngLat | null>(null);

  // Basemap & UI state
  const [pmtilesReady, setPmtilesReady] = useState<boolean | null>(null);
  const [basemapMode, setBasemapMode] = useState<BasemapMode>("light");
  const satelliteEnabled = Boolean(appConfig.satellite_tile_url || appConfig.basemap_online_fallback);
  const [mode, setMode] = useState<SurveyMode>("patok");
  const [preset, setPreset] = useState<CalibrationPresetKey>("precise");
  const [gpsActive, setGpsActive] = useState(false);
  const [wakeLocked, setWakeLocked] = useState(false);
  const [gpsError, setGpsError] = useState("");
  const [calibState, setCalibState] = useState<CalibrationState>({
    stage: "idle",
    elapsedSec: 0,
    warmupProgressPct: 0,
    sampleCount: 0,
    acceptedCount: 0,
    latestAccuracyM: null,
    bestAccuracyM: null,
    jitterSigmaM: null,
    gnssSourceHint: "GPS belum diaktifkan",
    offset: null,
    latestFix: null,
  });

  // Offset calibration mode
  const [pickingOffsetRef, setPickingOffsetRef] = useState(false);
  const [offsetMsg, setOffsetMsg] = useState("");

  // Patok averaging countdown state
  const [patokDurationSec, setPatokDurationSec] = useState(8);
  const [patokRemainingSec, setPatokRemainingSec] = useState<number | null>(null);
  const [patokLastNote, setPatokLastNote] = useState("");

  // Walk-around state
  const [walkActive, setWalkActive] = useState(false);
  const [minStepMeters, setMinStepMeters] = useState(2);
  const [spikeNotice, setSpikeNotice] = useState("");

  // Geometry state (live vertices & accuracy per vertex)
  const [vertices, setVertices] = useState<LngLat[]>([]);
  const [vertexAccuracies, setVertexAccuracies] = useState<number[]>([]);
  const [captureMethod, setCaptureMethod] = useState<
    "gps_walk" | "gps_patok" | "manual_draw" | "hybrid" | "import_file"
  >("gps_patok");

  // Draft recovery
  const [pendingDraft, setPendingDraft] = useState<AreaSurveyDraft | null>(null);

  // Validation & metadata form
  const [validation, setValidation] = useState<GeometryValidationResult | null>(null);
  const [validating, setValidating] = useState(false);
  const [name, setName] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [description, setDescription] = useState("");
  const [photos, setPhotos] = useState<(CompressedPhotoResult & { previewUrl: string })[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState("");
  const [showSaveDrawer, setShowSaveDrawer] = useState(false);

  const liveAreaM2 = polygonAreaM2(vertices);
  const livePerimeterM = polygonPerimeterMeters(vertices);

  useEffect(() => {
    if (!categoryId && catsQ.data?.items[0]) setCategoryId(catsQ.data.items[0].id);
  }, [catsQ.data, categoryId]);

  useEffect(() => {
    ensurePMTilesProtocol();
    checkLocalPMTilesAvailable().then(setPmtilesReady);
    loadAreaDraft().then((draft) => {
      if (draft && draft.vertices.length > 0) setPendingDraft(draft);
    });
  }, []);

  // Auto-save every vertex immediately to IndexedDB so signal loss/refresh never loses survey data
  useEffect(() => {
    if (vertices.length === 0) return;
    void saveAreaDraft({
      name,
      ownerName,
      description,
      categoryId,
      captureMethod,
      preset,
      vertices,
      vertexAccuracies,
      offset: calibState.offset,
      calibrationDurationSec: calibState.elapsedSec,
    });
  }, [vertices, vertexAccuracies, name, ownerName, description, categoryId, captureMethod, preset, calibState.offset, calibState.elapsedSec]);

  // Update GeoJSON overlay layers whenever vertices or GPS fix change
  const updateMapOverlays = useCallback(
    (pts: LngLat[], fix: GpsSample | null) => {
      const map = mapRef.current;
      if (!map || !map.isStyleLoaded()) return;

      const polySrc = map.getSource("survey-poly") as maplibregl.GeoJSONSource | undefined;
      if (polySrc) {
        const features: GeoJSON.Feature[] = [];
        const poly = pointsToGeoJSONPolygon(pts);
        if (poly) {
          features.push({ type: "Feature", properties: { kind: "polygon" }, geometry: poly });
        } else if (pts.length >= 2) {
          features.push({
            type: "Feature",
            properties: { kind: "line" },
            geometry: { type: "LineString", coordinates: pts },
          });
        }
        pts.forEach((coord, i) => {
          features.push({
            type: "Feature",
            properties: { kind: "vertex", label: `P${i + 1}` },
            geometry: { type: "Point", coordinates: coord },
          });
        });
        polySrc.setData({ type: "FeatureCollection", features });
      }

      const gpsSrc = map.getSource("survey-gps") as maplibregl.GeoJSONSource | undefined;
      if (gpsSrc) {
        if (!fix) {
          gpsSrc.setData({ type: "FeatureCollection", features: [] });
        } else {
          gpsSrc.setData({
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                properties: { accuracy: fix.accuracyM },
                geometry: { type: "Point", coordinates: [fix.lng, fix.lat] },
              },
            ],
          });
        }
      }
    },
    []
  );

  useEffect(() => {
    updateMapOverlays(vertices, calibState.latestFix);
  }, [vertices, calibState.latestFix, updateMapOverlays]);

  // Initialize MapLibre + TerraDraw (preserving camera on Light <-> Satellite Hybrid switch)
  useEffect(() => {
    if (pmtilesReady === null || !mapContainerRef.current) return;
    let cancelled = false;

    resolveBasemapStyle({
      mode: basemapMode,
      pmtilesAvailable: pmtilesReady,
      onlineFallback: appConfig.basemap_online_fallback,
      satelliteUrl: appConfig.satellite_tile_url,
      satelliteAttribution: appConfig.satellite_attribution,
      basemapVersion: appConfig.basemap_version,
    }).then(({ style, usesAdminFallback }) => {
      if (cancelled || !mapContainerRef.current) return;

      const map = new maplibregl.Map({
        container: mapContainerRef.current,
        style,
        center: cameraRef.current.center,
        zoom: cameraRef.current.zoom,
        transformRequest: (url) =>
          url.startsWith(window.location.origin + "/api/") || url.startsWith(window.location.origin + "/basemap/")
            ? { url, credentials: "include" }
            : { url },
      });
      mapRef.current = map;

      map.addControl(new maplibregl.NavigationControl({ showCompass: true }), "bottom-right");
      map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

      map.on("moveend", () => {
        const c = map.getCenter();
        cameraRef.current = { center: [c.lng, c.lat], zoom: map.getZoom() };
      });

      map.on("load", () => {
        const origin = window.location.origin;

        if (usesAdminFallback) {
          map.addSource("survey-admin-bg", {
            type: "vector",
            tiles: [`${origin}/api/v1/tiles/regions/{z}/{x}/{y}`],
          });
          map.addLayer({
            id: "survey-admin-bg-fill",
            type: "fill",
            source: "survey-admin-bg",
            "source-layer": "regions",
            paint: { "fill-color": "#f1f5f9", "fill-opacity": 0.85 },
          });
          map.addLayer({
            id: "survey-admin-bg-line",
            type: "line",
            source: "survey-admin-bg",
            "source-layer": "regions",
            paint: { "line-color": "#64748b", "line-width": 1 },
          });
        }

        // Existing mapped_areas so surveyor can visually avoid overlaps
        map.addSource("existing-areas", {
          type: "vector",
          tiles: [`${origin}/api/v1/tiles/areas/{z}/{x}/{y}`],
          minzoom: 5,
          maxzoom: 18,
        });
        map.addLayer({
          id: "existing-areas-fill",
          type: "fill",
          source: "existing-areas",
          "source-layer": "areas",
          paint: { "fill-color": "#f59e0b", "fill-opacity": 0.2 },
        });
        map.addLayer({
          id: "existing-areas-line",
          type: "line",
          source: "existing-areas",
          "source-layer": "areas",
          paint: { "line-color": "#d97706", "line-width": 1.5, "line-dasharray": [2, 2] },
        });

        // Active survey polygon & numbered vertices
        map.addSource("survey-poly", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: "survey-poly-fill",
          type: "fill",
          source: "survey-poly",
          filter: ["==", ["get", "kind"], "polygon"],
          paint: { "fill-color": "#14b8a6", "fill-opacity": 0.3 },
        });
        map.addLayer({
          id: "survey-poly-line",
          type: "line",
          source: "survey-poly",
          filter: ["in", ["get", "kind"], ["literal", ["polygon", "line"]]],
          paint: {
            "line-color": basemapMode === "satellite" ? "#2dd4bf" : "#0f766e",
            "line-width": 3,
          },
        });
        map.addLayer({
          id: "survey-poly-vertices",
          type: "circle",
          source: "survey-poly",
          filter: ["==", ["get", "kind"], "vertex"],
          paint: {
            "circle-radius": 6,
            "circle-color": "#ffffff",
            "circle-stroke-width": 2.5,
            "circle-stroke-color": "#0f766e",
          },
        });

        // Live GPS dot
        map.addSource("survey-gps", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
        });
        map.addLayer({
          id: "survey-gps-halo",
          type: "circle",
          source: "survey-gps",
          paint: { "circle-radius": 18, "circle-color": "#0ea5e9", "circle-opacity": 0.25 },
        });
        map.addLayer({
          id: "survey-gps-dot",
          type: "circle",
          source: "survey-gps",
          paint: {
            "circle-radius": 7,
            "circle-color": "#0284c7",
            "circle-stroke-width": 2.5,
            "circle-stroke-color": "#ffffff",
          },
        });

        // Setup TerraDraw for vertex dragging, midpoint insertion, & manual drawing
        const draw = new TerraDraw({
          adapter: new TerraDrawMapLibreGLAdapter({ map }),
          modes: [
            new TerraDrawPolygonMode(),
            new TerraDrawSelectMode({
              flags: {
                polygon: {
                  feature: {
                    draggable: true,
                    coordinates: {
                      draggable: true,
                      midpoints: true,
                      deletable: true,
                    },
                  },
                },
              },
            }),
          ],
        });
        draw.start();
        draw.setMode("static");
        draw.on("change", () => {
          if (syncingDrawRef.current) return;
          const snap = draw.getSnapshot();
          const poly = snap.find((f) => f.geometry.type === "Polygon");
          if (poly && poly.geometry.type === "Polygon") {
            const ring = extractOuterRing(poly.geometry);
            if (ring.length >= 3) {
              setVertices(ring);
              setCaptureMethod((prev) => (prev === "gps_patok" || prev === "gps_walk" ? "hybrid" : "manual_draw"));
              setValidation(null);
            }
          }
        });
        drawRef.current = draw;

        updateMapOverlays(vertices, calibState.latestFix);

        // Fit to pelapor's region on fresh open
        if (vertices.length === 0 && user?.assigned_region_code) {
          api
            .getWilayah(user.assigned_region_code)
            .then((reg) => {
              map.fitBounds(
                [
                  [reg.bbox_min_lng, reg.bbox_min_lat],
                  [reg.bbox_max_lng, reg.bbox_max_lat],
                ],
                { padding: 48, duration: 500, maxZoom: 15 }
              );
            })
            .catch(() => {});
        }
      });
    });

    return () => {
      cancelled = true;
      try {
        drawRef.current?.stop();
      } catch {
        // ignore stop error
      }
      drawRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pmtilesReady, basemapMode, appConfig.basemap_online_fallback, appConfig.satellite_tile_url]);

  // Handle Benchmark Offset click on map
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !pickingOffsetRef) return;

    const onClick = (e: maplibregl.MapMouseEvent) => {
      const latest = calibState.latestFix;
      if (!latest) {
        setOffsetMsg("Aktifkan GPS terlebih dahulu sebelum memilih patok referensi.");
        setPickingOffsetRef(false);
        return;
      }
      // Remove any existing offset so we compute offset against raw position
      const rawLat = latest.lat - (calibState.offset?.dLat ?? 0);
      const rawLng = latest.lng - (calibState.offset?.dLng ?? 0);
      const res = computeBenchmarkOffset({ lat: rawLat, lng: rawLng }, { lat: e.lngLat.lat, lng: e.lngLat.lng });
      if (!res.ok) {
        setOffsetMsg(res.error);
      } else {
        calibEngineRef.current.setOffset(res.offset);
        setCalibState((prev) => ({ ...prev, offset: res.offset }));
        setOffsetMsg(`Kalibrasi offset aktif: geser ${res.offset.offsetMeters} m`);
      }
      setPickingOffsetRef(false);
    };

    map.getCanvas().style.cursor = "crosshair";
    map.once("click", onClick);
    return () => {
      map.getCanvas().style.cursor = "";
      map.off("click", onClick);
    };
  }, [pickingOffsetRef, calibState.latestFix, calibState.offset]);

  // Toggle TerraDraw editing mode smoothly
  useEffect(() => {
    const draw = drawRef.current;
    if (!draw) return;

    syncingDrawRef.current = true;
    try {
      draw.clear();
      if (mode === "edit") {
        const closed = closeRing(vertices);
        if (closed.length >= 4) {
          draw.addFeatures([
            {
              type: "Feature",
              geometry: { type: "Polygon", coordinates: [closed] },
              properties: { mode: "polygon" },
            },
          ]);
          draw.setMode("select");
        } else {
          draw.setMode("polygon");
        }
      } else {
        draw.setMode("static");
      }
    } finally {
      window.setTimeout(() => {
        syncingDrawRef.current = false;
      }, 60);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // Cleanup GPS watch & WakeLock on unmount
  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
      void wakeLockRef.current.disable();
    };
  }, []);

  const startGpsCalibration = async () => {
    if (!navigator.geolocation) {
      setGpsError("Browser ini tidak mendukung Geolocation API. Pastikan diakses melalui HTTPS.");
      return;
    }
    setGpsError("");
    calibEngineRef.current.setPreset(preset);
    calibEngineRef.current.reset();
    kalmanRef.current.reset();

    const locked = await wakeLockRef.current.enable();
    setWakeLocked(locked);
    setGpsActive(true);

    watchIdRef.current = navigator.geolocation.watchPosition(
      (pos) => {
        const sample: GpsSample = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracyM: pos.coords.accuracy,
          altitudeM: pos.coords.altitude,
          speedMps: pos.coords.speed,
          headingDeg: pos.coords.heading,
          timestampMs: pos.timestamp || Date.now(),
        };

        const st = calibEngineRef.current.ingest(sample);
        setCalibState(st);

        if (st.latestFix && st.sampleCount === 1) {
          mapRef.current?.flyTo({ center: [st.latestFix.lng, st.latestFix.lat], zoom: 18, duration: 700 });
        }

        // Collect static patok averaging buffer when active
        if (patokCollectingRef.current && st.latestFix) {
          if (sample.accuracyM <= CALIBRATION_PRESETS[preset].maxAccuracyM * 1.5) {
            patokBufferRef.current.push(st.latestFix);
          }
        }

        // Process walk-around realtime tracking
        if (walkActiveRef.current && st.latestFix) {
          const maxAcc = CALIBRATION_PRESETS[preset].maxAccuracyM;
          if (sample.accuracyM <= maxAcc) {
            const kf = kalmanRef.current.process(
              st.latestFix.lat,
              st.latestFix.lng,
              sample.accuracyM,
              sample.timestampMs
            );
            if (kf.rejected) {
              setSpikeNotice(kf.reason ?? "Lonjakan GPS disaring");
            } else {
              setSpikeNotice("");
              const candidate: LngLat = [kf.lng, kf.lat];
              const last = lastRecordedVertexRef.current;
              if (!last || haversineMeters(last, candidate) >= minStepMeters) {
                lastRecordedVertexRef.current = candidate;
                setVertices((prev) => [...prev, candidate]);
                setVertexAccuracies((prev) => [...prev, Math.round(kf.estimatedAccuracyM * 100) / 100]);
                setValidation(null);
              }
            }
          }
        }
      },
      (err) => {
        setGpsError(
          err.code === err.PERMISSION_DENIED
            ? "Izin lokasi ditolak. Aktifkan izin GPS untuk situs ini (wajib HTTPS)."
            : `Gangguan sinyal GPS: ${err.message}`
        );
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
    );
  };

  const stopGpsCalibration = async () => {
    if (watchIdRef.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    walkActiveRef.current = false;
    setWalkActive(false);
    setGpsActive(false);
    await wakeLockRef.current.disable();
    setWakeLocked(false);
  };

  // Mode Patok Sudut: static weighted averaging over N seconds
  const capturePatokCorner = () => {
    if (!gpsActive) {
      setGpsError("Aktifkan & kalibrasi GPS terlebih dahulu.");
      return;
    }
    setPatokLastNote("");
    patokBufferRef.current = calibState.latestFix ? [calibState.latestFix] : [];
    patokCollectingRef.current = true;
    setPatokRemainingSec(patokDurationSec);

    let remain = patokDurationSec;
    const interval = window.setInterval(() => {
      remain -= 1;
      setPatokRemainingSec(remain);
      if (remain <= 0) {
        window.clearInterval(interval);
        patokCollectingRef.current = false;
        setPatokRemainingSec(null);
        const result = computeWeightedPatok(patokBufferRef.current);
        if (!result) {
          setPatokLastNote("Belum ada sampel GPS yang memenuhi ambang akurasi. Coba tunggu sebentar.");
          return;
        }
        const pt: LngLat = [result.lng, result.lat];
        lastRecordedVertexRef.current = pt;
        setVertices((prev) => [...prev, pt]);
        setVertexAccuracies((prev) => [...prev, result.avgAccuracyM]);
        setCaptureMethod("gps_patok");
        setValidation(null);
        setPatokLastNote(
          `Patok direkam dari ${result.sampleCount} sampel (±${result.avgAccuracyM}m, sebaran ${result.spreadM}m${
            result.discardedCount > 0 ? `, ${result.discardedCount} outlier dibuang` : ""
          })`
        );
      }
    }, 1000);
  };

  const toggleWalkAround = () => {
    if (!gpsActive) {
      setGpsError("Aktifkan & kalibrasi GPS terlebih dahulu.");
      return;
    }
    const next = !walkActive;
    walkActiveRef.current = next;
    setWalkActive(next);
    if (next) {
      setCaptureMethod("gps_walk");
      kalmanRef.current.reset();
    }
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    setSaveErr("");
    try {
      const text = await file.text();
      const parsed = parseSurveyText(file.name, text);
      setVertices(parsed.points);
      setVertexAccuracies([]);
      setCaptureMethod("import_file");
      if (parsed.name && !name) setName(parsed.name);
      setValidation(null);

      // Fit map bounds to imported polygon
      if (mapRef.current && parsed.points.length >= 3) {
        const lngs = parsed.points.map((p) => p[0]);
        const lats = parsed.points.map((p) => p[1]);
        mapRef.current.fitBounds(
          [
            [Math.min(...lngs), Math.min(...lats)],
            [Math.max(...lngs), Math.max(...lats)],
          ],
          { padding: 56, maxZoom: 18 }
        );
      }
    } catch (e) {
      setSaveErr(e instanceof Error ? e.message : "Gagal membaca file survey");
    }
  };

  const handleValidateServer = async () => {
    setSaveErr("");
    const poly = pointsToGeoJSONPolygon(vertices);
    if (!poly) {
      setSaveErr("Minimal diperlukan 3 titik sudut untuk membentuk bidang poligon.");
      return;
    }
    setValidating(true);
    try {
      const res = await api.validateAreaGeometry(poly);
      setValidation(res);
      setShowSaveDrawer(true);
    } catch (e) {
      setSaveErr(e instanceof ApiError ? e.message : "Gagal memvalidasi geometri di server");
    } finally {
      setValidating(false);
    }
  };

  const handleSaveArea = async (status: "draft" | "diajukan") => {
    setSaveErr("");
    const poly = pointsToGeoJSONPolygon(vertices);
    if (!poly) {
      setSaveErr("Minimal 3 titik sudut diperlukan.");
      return;
    }
    if (name.trim().length < 2) {
      setSaveErr("Nama bidang/wilayah minimal 2 karakter.");
      return;
    }
    if (!categoryId) {
      setSaveErr("Pilih kategori lahan/wilayah.");
      return;
    }

    setSaving(true);
    try {
      const avgAcc =
        vertexAccuracies.length > 0
          ? Math.round((vertexAccuracies.reduce((a, b) => a + b, 0) / vertexAccuracies.length) * 100) / 100
          : calibState.bestAccuracyM;

      const res = await api.createArea({
        category_id: categoryId,
        name: name.trim(),
        owner_name: ownerName.trim(),
        description: description.trim(),
        status,
        geometry: poly,
        capture_method: captureMethod,
        gps_meta: {
          preset,
          calibration_stage: calibState.stage,
          calibration_duration_s: calibState.elapsedSec,
          avg_accuracy_m: avgAcc,
          best_accuracy_m: calibState.bestAccuracyM,
          jitter_sigma_m: calibState.jitterSigmaM,
          gnss_source_hint: calibState.gnssSourceHint,
          offset: calibState.offset,
          vertex_count: vertices.length,
        },
      });

      for (const p of photos) {
        const fd = new FormData();
        fd.append("entity_type", "mapped_area");
        fd.append("entity_id", res.area.id);
        fd.append("file", p.file);
        fd.append("width", String(p.width));
        fd.append("height", String(p.height));
        if (p.exifLat !== null && p.exifLng !== null) {
          fd.append("exif_lat", String(p.exifLat));
          fd.append("exif_lng", String(p.exifLng));
        }
        await api.uploadMedia(fd);
      }

      await clearAreaDraft();
      await stopGpsCalibration();
      qc.invalidateQueries({ queryKey: ["areas"] });
      qc.invalidateQueries({ queryKey: ["dashboard-summary"] });
      onSaved(res.area.id);
    } catch (e) {
      setSaveErr(e instanceof ApiError ? e.message : "Gagal menyimpan pemetaan");
    } finally {
      setSaving(false);
    }
  };

  const stageTone =
    calibState.stage === "calibrated"
      ? "bg-emerald-500/15 text-[var(--signal-ok)] border-emerald-500/40"
      : calibState.stage === "converging"
        ? "bg-amber-500/15 text-[var(--signal-warn)] border-amber-500/40"
        : calibState.stage === "warming_up"
          ? "bg-rose-500/15 text-[var(--signal-danger)] border-rose-500/40"
          : "bg-[var(--bg-subtle)] text-[var(--fg-secondary)] border-[var(--border-default)]";

  const stageLabel =
    calibState.stage === "calibrated"
      ? "Terkalibrasi — Siap Ukur"
      : calibState.stage === "converging"
        ? `Menstabilkan (${calibState.warmupProgressPct}%)`
        : calibState.stage === "warming_up"
          ? "Pemanasan Cold-Start..."
          : "GPS Nonaktif";

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[var(--bg-canvas)] text-[var(--fg-primary)]">
      {/* Top Studio Toolbar */}
      <header className="shrink-0 border-b border-[var(--border-default)] bg-[var(--bg-surface)] px-3 sm:px-4 py-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={async () => {
              await stopGpsCalibration();
              onClose();
            }}
            aria-label="Tutup pemetaan"
            className="h-10 w-10 inline-flex items-center justify-center rounded-xl border border-[var(--border-default)] hover:bg-[var(--bg-subtle)] cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-sm font-semibold truncate">Pemetaan Wilayah / Tanah (GPS Realtime)</h1>
            <div className="text-[11px] font-mono-tabular text-[var(--fg-secondary)]">
              {vertices.length} titik · Luas: <strong>{formatArea(liveAreaM2)}</strong> · Keliling:{" "}
              <strong>{livePerimeterM.toFixed(1)} m</strong>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {satelliteEnabled && (
            <button
              type="button"
              onClick={() => setBasemapMode((m) => (m === "satellite" ? "light" : "satellite"))}
              className={`h-9 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
                basemapMode === "satellite"
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "border-[var(--border-strong)]"
              }`}
            >
              <Satellite className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{basemapMode === "satellite" ? "Satelit Hybrid" : "Satelit"}</span>
            </button>
          )}
          <label className="h-9 px-2.5 rounded-lg border border-[var(--border-strong)] text-xs font-medium inline-flex items-center gap-1 cursor-pointer hover:border-[var(--accent)]">
            <Upload className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Import GPX/KML</span>
            <input
              type="file"
              accept=".geojson,.json,.gpx,.kml"
              onChange={(e) => handleImportFile(e.target.files?.[0] ?? null)}
              className="hidden"
            />
          </label>
          <button
            type="button"
            disabled={vertices.length < 3 || validating}
            onClick={handleValidateServer}
            className="h-9 px-3 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-semibold disabled:opacity-40 cursor-pointer"
          >
            {validating ? "Validasi..." : "Validasi & Simpan"}
          </button>
        </div>
      </header>

      {/* Draft Recovery Banner */}
      {pendingDraft && (
        <div className="shrink-0 bg-amber-500/15 border-b border-amber-500/30 px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span>
            Ditemukan draft pengukuran tersimpan lokal ({pendingDraft.vertices.length} titik sudut) — anti-hilang saat sinyal putus.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setVertices(pendingDraft.vertices);
                setVertexAccuracies(pendingDraft.vertexAccuracies);
                setName(pendingDraft.name);
                setOwnerName(pendingDraft.ownerName);
                setDescription(pendingDraft.description);
                if (pendingDraft.categoryId) setCategoryId(pendingDraft.categoryId);
                setCaptureMethod(pendingDraft.captureMethod);
                setPreset(pendingDraft.preset);
                setPendingDraft(null);
              }}
              className="px-2.5 py-1 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-semibold cursor-pointer"
            >
              Lanjutkan Draft
            </button>
            <button
              type="button"
              onClick={() => {
                void clearAreaDraft();
                setPendingDraft(null);
              }}
              className="px-2.5 py-1 rounded-md border border-[var(--border-strong)] cursor-pointer"
            >
              Buang
            </button>
          </div>
        </div>
      )}

      {/* Main Split: Map Canvas + Controls */}
      <div className="relative flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
        {/* Map Canvas */}
        <div className="relative flex-1 min-h-[45vh]">
          <div ref={mapContainerRef} className="h-full w-full" />

          {/* Floating Real-time GPS Telemetry HUD */}
          <div className="absolute top-3 left-3 right-3 sm:right-auto sm:w-88 z-20 glass-panel rounded-2xl border border-[var(--border-default)] p-3 shadow-lg space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${stageTone}`}>
                <Compass className="h-3.5 w-3.5" />
                {stageLabel}
              </span>
              {!gpsActive ? (
                <button
                  type="button"
                  onClick={startGpsCalibration}
                  className="h-8 px-3 rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-semibold cursor-pointer"
                >
                  Aktifkan GPS
                </button>
              ) : (
                <button
                  type="button"
                  onClick={stopGpsCalibration}
                  className="h-8 px-2.5 rounded-lg border border-rose-500/40 text-[var(--signal-danger)] text-xs font-semibold cursor-pointer"
                >
                  Stop GPS
                </button>
              )}
            </div>

            {/* Calibration Progress Bar */}
            {gpsActive && calibState.stage !== "calibrated" && (
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                <div
                  className="h-full bg-[var(--accent)] transition-all"
                  style={{ width: `${calibState.warmupProgressPct}%` }}
                />
              </div>
            )}

            {/* Telemetry Readout Grid */}
            <div className="grid grid-cols-3 gap-1.5 text-center">
              <div className="rounded-lg bg-[var(--bg-surface)]/80 border border-[var(--border-default)] py-1.5 px-1">
                <div className="text-[10px] text-[var(--fg-muted)]">Akurasi</div>
                <div className="font-mono-tabular text-xs font-bold">
                  {calibState.latestAccuracyM !== null ? `±${calibState.latestAccuracyM}m` : "—"}
                </div>
              </div>
              <div className="rounded-lg bg-[var(--bg-surface)]/80 border border-[var(--border-default)] py-1.5 px-1">
                <div className="text-[10px] text-[var(--fg-muted)]">Stabilitas σ</div>
                <div className="font-mono-tabular text-xs font-bold">
                  {calibState.jitterSigmaM !== null ? `${calibState.jitterSigmaM}m` : "—"}
                </div>
              </div>
              <div className="rounded-lg bg-[var(--bg-surface)]/80 border border-[var(--border-default)] py-1.5 px-1">
                <div className="text-[10px] text-[var(--fg-muted)]">Terbaik</div>
                <div className="font-mono-tabular text-xs font-bold text-[var(--signal-ok)]">
                  {calibState.bestAccuracyM !== null ? `±${calibState.bestAccuracyM}m` : "—"}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between text-[11px] text-[var(--fg-secondary)]">
              <span className="truncate">{calibState.gnssSourceHint}</span>
              <span className="shrink-0 font-mono-tabular">
                {wakeLocked ? "Layar Terkunci Aktif" : `${calibState.elapsedSec}d`}
              </span>
            </div>

            {gpsError && <div className="text-xs text-[var(--signal-danger)] font-medium">{gpsError}</div>}
            {spikeNotice && <div className="text-[11px] text-[var(--signal-warn)]">{spikeNotice}</div>}
          </div>
        </div>

        {/* Right / Bottom Field Control Dock */}
        <aside className="shrink-0 lg:w-96 border-t lg:border-t-0 lg:border-l border-[var(--border-default)] bg-[var(--bg-surface)] overflow-y-auto p-3.5 space-y-3.5 max-h-[46vh] lg:max-h-none">
          {/* Calibration Preset & Optional Benchmark Offset */}
          <div className="space-y-2 rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)]/40 p-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-semibold">Target Kalibrasi GPS</label>
              <select
                value={preset}
                onChange={(e) => {
                  const pKey = e.target.value as CalibrationPresetKey;
                  setPreset(pKey);
                  calibEngineRef.current.setPreset(pKey);
                }}
                className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 text-xs"
              >
                {Object.values(CALIBRATION_PRESETS).map((pr) => (
                  <option key={pr.key} value={pr.key}>
                    {pr.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={!gpsActive}
                onClick={() => {
                  setPickingOffsetRef((v) => !v);
                  setOffsetMsg("Ketuk titik patok referensi asli pada peta/satelit (maks. 15m).");
                }}
                className={`h-8 px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1 disabled:opacity-40 cursor-pointer ${
                  pickingOffsetRef
                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                    : "border-[var(--border-strong)]"
                }`}
              >
                <Crosshair className="h-3.5 w-3.5" />
                {pickingOffsetRef ? "Ketuk Titik di Peta..." : "Kalibrasi Offset Patok"}
              </button>
              {calibState.offset && (
                <button
                  type="button"
                  onClick={() => {
                    calibEngineRef.current.setOffset(null);
                    setCalibState((prev) => ({ ...prev, offset: null }));
                    setOffsetMsg("Offset direset.");
                  }}
                  className="h-8 px-2 rounded-lg border border-[var(--border-strong)] text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  Reset ({calibState.offset.offsetMeters}m)
                </button>
              )}
            </div>
            {offsetMsg && <div className="text-[11px] text-[var(--fg-secondary)]">{offsetMsg}</div>}
          </div>

          {/* Mode Tabs */}
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--bg-subtle)] p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => setMode("patok")}
              className={`h-9 rounded-lg inline-flex items-center justify-center gap-1 cursor-pointer ${
                mode === "patok" ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs" : "text-[var(--fg-secondary)]"
              }`}
            >
              <Target className="h-3.5 w-3.5" />
              Patok
            </button>
            <button
              type="button"
              onClick={() => setMode("walk")}
              className={`h-9 rounded-lg inline-flex items-center justify-center gap-1 cursor-pointer ${
                mode === "walk" ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs" : "text-[var(--fg-secondary)]"
              }`}
            >
              <Footprints className="h-3.5 w-3.5" />
              Keliling
            </button>
            <button
              type="button"
              onClick={() => setMode("edit")}
              className={`h-9 rounded-lg inline-flex items-center justify-center gap-1 cursor-pointer ${
                mode === "edit" ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs" : "text-[var(--fg-secondary)]"
              }`}
            >
              <Pencil className="h-3.5 w-3.5" />
              Edit Peta
            </button>
          </div>

          {/* Mode 1: Patok Sudut (Weighted Static Averaging) */}
          {mode === "patok" && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[var(--fg-secondary)]">Durasi rata-rata tiap sudut:</span>
                <select
                  value={patokDurationSec}
                  onChange={(e) => setPatokDurationSec(Number(e.target.value))}
                  className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-xs"
                >
                  <option value={5}>5 detik</option>
                  <option value={8}>8 detik (Disarankan)</option>
                  <option value={12}>12 detik (Ultra)</option>
                  <option value={15}>15 detik (Kanopi)</option>
                </select>
              </div>
              <button
                type="button"
                disabled={!gpsActive || patokRemainingSec !== null}
                onClick={capturePatokCorner}
                className="w-full h-12 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-[var(--accent-fg)] font-semibold text-sm disabled:opacity-50 cursor-pointer"
              >
                {patokRemainingSec !== null
                  ? `Mengukur Patok #${vertices.length + 1}... (${patokRemainingSec}d)`
                  : `Rekam Patok Sudut #${vertices.length + 1}`}
              </button>
              {patokLastNote && <p className="text-xs text-[var(--signal-ok)]">{patokLastNote}</p>}
            </div>
          )}

          {/* Mode 2: Walk-Around Realtime */}
          {mode === "walk" && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[var(--fg-secondary)]">Jarak minimum antar titik:</span>
                <select
                  value={minStepMeters}
                  onChange={(e) => setMinStepMeters(Number(e.target.value))}
                  className="h-8 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 text-xs"
                >
                  <option value={1}>1 meter (Detail)</option>
                  <option value={2}>2 meter (Standar)</option>
                  <option value={5}>5 meter (Lahan Luas)</option>
                </select>
              </div>
              <button
                type="button"
                disabled={!gpsActive}
                onClick={toggleWalkAround}
                className={`w-full h-12 rounded-xl font-semibold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer ${
                  walkActive
                    ? "bg-rose-600 text-white"
                    : "bg-[var(--accent)] text-[var(--accent-fg)]"
                }`}
              >
                {walkActive ? (
                  <>
                    <Square className="h-4 w-4" /> Hentikan Rekam Jalan Keliling
                  </>
                ) : (
                  <>
                    <Play className="h-4 w-4" /> Mulai Rekam Jalan Keliling
                  </>
                )}
              </button>
              {vertices.length >= 6 && (
                <button
                  type="button"
                  onClick={() => setVertices((prev) => simplifyPointsMeters(prev, 0.8))}
                  className="w-full h-9 rounded-lg border border-[var(--border-strong)] text-xs font-medium cursor-pointer"
                >
                  Sederhanakan Track (Douglas-Peucker 0.8m)
                </button>
              )}
            </div>
          )}

          {/* Mode 3: TerraDraw Manual Edit */}
          {mode === "edit" && (
            <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-subtle)]/50 p-3 text-xs text-[var(--fg-secondary)] space-y-1">
              <div className="font-semibold text-[var(--fg-primary)]">Editor Poligon Terra Draw Aktif</div>
              <p>
                {vertices.length >= 3
                  ? "Klik poligon di peta untuk menggeser titik sudut, klik titik tengah sisi untuk menambah sudut baru, atau geser seluruh bidang."
                  : "Klik langsung di peta untuk menggambar sudut bidang tanah (klik dua kali di titik terakhir untuk menutup poligon)."}
              </p>
            </div>
          )}

          {/* Quick Vertex Controls */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={vertices.length === 0}
              onClick={() => {
                setVertices((prev) => {
                  const next = prev.slice(0, -1);
                  lastRecordedVertexRef.current = next[next.length - 1] ?? null;
                  return next;
                });
                setVertexAccuracies((prev) => prev.slice(0, -1));
                setValidation(null);
              }}
              className="flex-1 h-9 rounded-lg border border-[var(--border-strong)] text-xs font-medium inline-flex items-center justify-center gap-1 disabled:opacity-40 cursor-pointer"
            >
              <Undo2 className="h-3.5 w-3.5" /> Undo Titik
            </button>
            <button
              type="button"
              disabled={vertices.length === 0}
              onClick={() => {
                setVertices([]);
                setVertexAccuracies([]);
                lastRecordedVertexRef.current = null;
                setValidation(null);
                void clearAreaDraft();
              }}
              className="flex-1 h-9 rounded-lg border border-rose-500/30 text-[var(--signal-danger)] text-xs font-medium inline-flex items-center justify-center gap-1 disabled:opacity-40 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" /> Bersihkan
            </button>
          </div>

          {saveErr && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-[var(--signal-danger)]">
              {saveErr}
            </div>
          )}

          {/* PostGIS Validation & Save Form */}
          {showSaveDrawer && validation && (
            <div className="space-y-3 pt-2 border-t border-[var(--border-default)]">
              <div
                className={`rounded-xl border p-3 text-xs space-y-1 ${
                  validation.valid && validation.in_scope
                    ? "border-emerald-500/30 bg-emerald-500/10"
                    : "border-rose-500/30 bg-rose-500/10"
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  {validation.valid && validation.in_scope ? (
                    <>
                      <ShieldCheck className="h-4 w-4 text-[var(--signal-ok)]" />
                      <span>Geometri Valid (PostGIS WGS84)</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="h-4 w-4 text-[var(--signal-danger)]" />
                      <span>{!validation.valid ? validation.reason : "Di luar wilayah tugas Anda"}</span>
                    </>
                  )}
                </div>
                {validation.valid && (
                  <>
                    <div className="font-mono-tabular">
                      Luas: <strong>{validation.area_m2.toLocaleString("id-ID")} m²</strong> ({validation.area_ha} ha) ·
                      Keliling: <strong>{validation.perimeter_m.toLocaleString("id-ID")} m</strong>
                    </div>
                    {validation.region && <div className="text-[var(--fg-secondary)]">{validation.region.full_name}</div>}
                  </>
                )}
              </div>

              {validation.overlaps.length > 0 && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-1">
                  <div className="font-semibold text-[var(--signal-warn)] flex items-center gap-1">
                    <AlertTriangle className="h-4 w-4" />
                    Peringatan Tumpang-Tindih ({validation.overlaps.length} bidang)
                  </div>
                  {validation.overlaps.map((ov) => (
                    <div key={ov.id} className="text-[var(--fg-secondary)]">
                      • <span className="font-mono-tabular">{ov.area_code}</span> ({ov.name}) — irisan{" "}
                      <strong>{ov.overlap_m2.toLocaleString("id-ID")} m²</strong>
                    </div>
                  ))}
                </div>
              )}

              <div className="space-y-2.5">
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Nama Bidang / Lokasi Tanah *"
                  className="w-full h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 text-sm"
                />
                <input
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  placeholder="Nama Pemilik / Pengelola (opsional)"
                  className="w-full h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 text-sm"
                />
                <select
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="w-full h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 text-sm"
                >
                  {catsQ.data?.items.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Catatan batas patok, kondisi lahan..."
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5 text-xs"
                />

                <div className="flex items-center justify-between text-xs">
                  <span>Foto Patok / Lokasi ({photos.length}/5)</span>
                  <label className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-[var(--border-strong)] cursor-pointer">
                    <Camera className="h-3.5 w-3.5" /> Tambah Foto
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      capture="environment"
                      onChange={async (e) => {
                        const files = Array.from(e.target.files ?? []).slice(0, Math.max(0, 5 - photos.length));
                        for (const f of files) {
                          const comp = await compressPhotoForUpload(f);
                          setPhotos((prev) => [...prev, { ...comp, previewUrl: URL.createObjectURL(comp.file) }]);
                        }
                      }}
                      className="hidden"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    disabled={saving || !validation.valid || !validation.in_scope}
                    onClick={() => handleSaveArea("draft")}
                    className="h-10 rounded-xl border border-[var(--border-strong)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer"
                  >
                    <Save className="h-3.5 w-3.5" /> Simpan Draft
                  </button>
                  <button
                    type="button"
                    disabled={saving || !validation.valid || !validation.in_scope}
                    onClick={() => handleSaveArea("diajukan")}
                    className="h-10 rounded-xl bg-[var(--accent)] text-[var(--accent-fg)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-40 cursor-pointer"
                  >
                    <Send className="h-3.5 w-3.5" /> {saving ? "Menyimpan..." : "Ajukan Verifikasi"}
                  </button>
                </div>
              </div>
            </div>
          )}

          {!showSaveDrawer && vertices.length >= 3 && (
            <button
              type="button"
              onClick={handleValidateServer}
              disabled={validating}
              className="w-full h-11 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <CheckCircle2 className="h-4 w-4" />
              {validating ? "Memvalidasi PostGIS..." : "Validasi Geometri & Cek Tumpang-Tindih"}
            </button>
          )}
        </aside>
      </div>
    </div>
  );
}
