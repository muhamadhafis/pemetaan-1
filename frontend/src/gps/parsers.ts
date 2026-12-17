import { closeRing, type LngLat } from "./geodesy";

export interface ParsedSurveyGeometry {
  name?: string;
  points: LngLat[];
  sourceFormat: "geojson" | "gpx" | "kml";
}

export function parseSurveyText(filename: string, text: string): ParsedSurveyGeometry {
  const lower = filename.toLowerCase();
  const trimmed = text.trim();

  if (lower.endsWith(".geojson") || lower.endsWith(".json") || trimmed.startsWith("{")) {
    return parseGeoJSON(trimmed);
  }
  if (lower.endsWith(".gpx") || trimmed.includes("<gpx")) {
    return parseGPX(trimmed);
  }
  if (lower.endsWith(".kml") || trimmed.includes("<kml")) {
    return parseKML(trimmed);
  }
  throw new Error("Format file tidak didukung. Gunakan .geojson, .gpx, atau .kml");
}

function parseGeoJSON(text: string): ParsedSurveyGeometry {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error("File JSON/GeoJSON rusak atau tidak valid");
  }

  let geom: GeoJSON.Geometry | null = null;
  let name: string | undefined;

  if (obj.type === "FeatureCollection" && Array.isArray(obj.features) && obj.features.length > 0) {
    const first = obj.features[0] as GeoJSON.Feature;
    geom = first.geometry;
    if (first.properties && typeof first.properties.name === "string") name = first.properties.name;
  } else if (obj.type === "Feature") {
    const f = obj as unknown as GeoJSON.Feature;
    geom = f.geometry;
    if (f.properties && typeof f.properties.name === "string") name = f.properties.name;
  } else if (typeof obj.type === "string") {
    geom = obj as unknown as GeoJSON.Geometry;
  }

  if (!geom) throw new Error("Tidak ditemukan geometri dalam GeoJSON");

  let coords: number[][] = [];
  if (geom.type === "Polygon" && geom.coordinates[0]) {
    coords = geom.coordinates[0];
  } else if (geom.type === "MultiPolygon" && geom.coordinates[0]?.[0]) {
    coords = geom.coordinates[0][0];
  } else if (geom.type === "LineString") {
    coords = geom.coordinates;
  } else {
    throw new Error(`Tipe geometri '${geom.type}' tidak didukung untuk bidang tanah (butuh Polygon/LineString)`);
  }

  const pts = validateIndonesiaPoints(coords.map((c) => [c[0], c[1]] as LngLat));
  return { name, points: pts, sourceFormat: "geojson" };
}

function parseGPX(xmlText: string): ParsedSurveyGeometry {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  if (doc.querySelector("parsererror")) {
    throw new Error("Format XML GPX tidak valid");
  }

  const name = doc.querySelector("trk > name, rte > name, metadata > name")?.textContent?.trim() || undefined;
  let nodes = Array.from(doc.querySelectorAll("trkpt"));
  if (nodes.length < 3) nodes = Array.from(doc.querySelectorAll("rtept"));
  if (nodes.length < 3) nodes = Array.from(doc.querySelectorAll("wpt"));

  const raw: LngLat[] = [];
  for (const el of nodes) {
    const lat = Number(el.getAttribute("lat"));
    const lon = Number(el.getAttribute("lon"));
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      raw.push([lon, lat]);
    }
  }
  return { name, points: validateIndonesiaPoints(raw), sourceFormat: "gpx" };
}

function parseKML(xmlText: string): ParsedSurveyGeometry {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  if (doc.querySelector("parsererror")) {
    throw new Error("Format XML KML tidak valid");
  }

  const name = doc.querySelector("Placemark > name, Document > name")?.textContent?.trim() || undefined;
  const coordNode = doc.querySelector("Polygon coordinates, LinearRing coordinates, LineString coordinates, coordinates");
  if (!coordNode?.textContent) {
    throw new Error("Tidak ditemukan tag <coordinates> di dalam file KML");
  }

  const raw: LngLat[] = [];
  for (const token of coordNode.textContent.trim().split(/\s+/)) {
    const parts = token.split(",");
    if (parts.length >= 2) {
      const lng = Number(parts[0]);
      const lat = Number(parts[1]);
      if (Number.isFinite(lng) && Number.isFinite(lat)) {
        raw.push([lng, lat]);
      }
    }
  }
  return { name, points: validateIndonesiaPoints(raw), sourceFormat: "kml" };
}

function validateIndonesiaPoints(raw: LngLat[]): LngLat[] {
  const closed = closeRing(raw);
  if (closed.length < 4) {
    throw new Error("Minimal diperlukan 3 titik sudut berbeda untuk membentuk bidang poligon");
  }
  // Drop closing point so editor receives distinct vertices
  const vertices = closed.slice(0, -1);
  for (const [lng, lat] of vertices) {
    if (lng < 94.0 || lng > 142.0 || lat < -12.0 || lat > 7.0) {
      throw new Error("Sebagian koordinat berada di luar wilayah Indonesia (94..142°E, -12..7°N)");
    }
  }
  return vertices;
}
