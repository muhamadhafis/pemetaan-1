const EARTH_RADIUS_M = 6371008.8;
const DEG_TO_RAD = Math.PI / 180;

export type LngLat = [number, number];

export function haversineMeters(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * DEG_TO_RAD;
  const dLng = (b[0] - a[0]) * DEG_TO_RAD;
  const lat1 = a[1] * DEG_TO_RAD;
  const lat2 = b[1] * DEG_TO_RAD;

  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function closeRing(points: LngLat[]): LngLat[] {
  const cleaned: LngLat[] = [];
  for (const pt of points) {
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
    const prev = cleaned[cleaned.length - 1];
    if (!prev || haversineMeters(prev, pt) >= 0.05) {
      cleaned.push([pt[0], pt[1]]);
    }
  }
  if (cleaned.length < 3) return [];
  const first = cleaned[0];
  const last = cleaned[cleaned.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    cleaned.push([first[0], first[1]]);
  }
  return cleaned;
}

// Chamberlain & Duquette (2007) spherical excess geodesic polygon area in m² (same formula as Turf.js)
export function polygonAreaM2(points: LngLat[]): number {
  const ring = closeRing(points);
  if (ring.length < 4) return 0;

  let total = 0;
  const n = ring.length - 1;
  for (let i = 0; i < n; i++) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % n];
    const p3 = ring[(i + 2) % n];
    total += (p3[0] * DEG_TO_RAD - p1[0] * DEG_TO_RAD) * Math.sin(p2[1] * DEG_TO_RAD);
  }
  return Math.abs((total * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
}

export function polygonPerimeterMeters(points: LngLat[]): number {
  const ring = closeRing(points);
  if (ring.length < 4) return 0;
  let perim = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    perim += haversineMeters(ring[i], ring[i + 1]);
  }
  return perim;
}

export function pointsToGeoJSONPolygon(points: LngLat[]): GeoJSON.Polygon | null {
  const ring = closeRing(points);
  if (ring.length < 4) return null;
  return {
    type: "Polygon",
    coordinates: [ring],
  };
}

export function extractOuterRing(geom: GeoJSON.Geometry): LngLat[] {
  let raw: number[][] = [];
  if (geom.type === "Polygon" && geom.coordinates[0]) {
    raw = geom.coordinates[0];
  } else if (geom.type === "MultiPolygon" && geom.coordinates[0]?.[0]) {
    raw = geom.coordinates[0][0];
  }
  if (raw.length < 4) return [];
  const pts: LngLat[] = raw.map((c) => [c[0], c[1]]);
  // Strip duplicate closing vertex for editor state
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (first[0] === last[0] && first[1] === last[1]) {
    pts.pop();
  }
  return pts;
}

// Local equirectangular Douglas-Peucker simplification (tolerance in meters)
export function simplifyPointsMeters(points: LngLat[], toleranceM: number): LngLat[] {
  if (points.length <= 2 || toleranceM <= 0) return points;
  const refLat = points[0][1] * DEG_TO_RAD;
  const mPerDegLat = 111132.954;
  const mPerDegLng = 111319.491 * Math.cos(refLat);

  const toXY = (p: LngLat): [number, number] => [p[0] * mPerDegLng, p[1] * mPerDegLat];

  function perpDist(p: LngLat, a: LngLat, b: LngLat): number {
    const [px, py] = toXY(p);
    const [ax, ay] = toXY(a);
    const [bx, by] = toXY(b);
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - ax, py - ay);
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  function dp(start: number, end: number, out: LngLat[]) {
    let maxDist = -1;
    let index = -1;
    for (let i = start + 1; i < end; i++) {
      const d = perpDist(points[i], points[start], points[end]);
      if (d > maxDist) {
        maxDist = d;
        index = i;
      }
    }
    if (maxDist > toleranceM && index !== -1) {
      dp(start, index, out);
      out.push(points[index]);
      dp(index, end, out);
    }
  }

  const result: LngLat[] = [points[0]];
  dp(0, points.length - 1, result);
  result.push(points[points.length - 1]);
  return result;
}
