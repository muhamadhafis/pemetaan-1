import { describe, expect, it } from "vitest";
import {
  CalibrationEngine,
  computeBenchmarkOffset,
  computeWeightedPatok,
  type GpsSample,
} from "./calibration";
import { haversineMeters, polygonAreaM2, polygonPerimeterMeters, simplifyPointsMeters } from "./geodesy";
import { KalmanFilter2D } from "./kalman";
import { parseSurveyText } from "./parsers";

describe("Geodesy", () => {
  it("computes accurate geodesic area and perimeter for ~100m x 100m Jakarta parcel", () => {
    // 0.0009 deg lat ≈ 100m, 0.000905 deg lng at -6.175° ≈ 100m
    const parcel: [number, number][] = [
      [106.8265, -6.175],
      [106.827405, -6.175],
      [106.827405, -6.1759],
      [106.8265, -6.1759],
    ];
    const area = polygonAreaM2(parcel);
    const perim = polygonPerimeterMeters(parcel);
    expect(area).toBeGreaterThan(9500);
    expect(area).toBeLessThan(10500);
    expect(perim).toBeGreaterThan(390);
    expect(perim).toBeLessThan(410);
  });

  it("simplifies collinear walk-around points cleanly", () => {
    const pts: [number, number][] = [
      [106.826, -6.175],
      [106.8265, -6.175001],
      [106.827, -6.175],
    ];
    const simp = simplifyPointsMeters(pts, 1.0);
    expect(simp).toHaveLength(2);
  });
});

describe("KalmanFilter2D", () => {
  it("smooths noisy readings and rejects impossible GPS teleport spikes", () => {
    const kf = new KalmanFilter2D();
    const r1 = kf.process(-6.175, 106.827, 4.0, 1000);
    expect(r1.rejected).toBe(false);

    // 500m spike in 1 second -> must be rejected
    const spike = kf.process(-6.1795, 106.827, 4.0, 2000);
    expect(spike.rejected).toBe(true);
    expect(spike.lat).toBeCloseTo(-6.175, 4);

    // Normal 2m walking step -> accepted
    const step = kf.process(-6.17502, 106.827, 3.0, 3000);
    expect(step.rejected).toBe(false);
    expect(step.estimatedAccuracyM).toBeLessThan(3.5);
  });
});

describe("CalibrationEngine & PatokAverager", () => {
  it("discards cold-start samples and transitions to calibrated once converged", () => {
    const eng = new CalibrationEngine("standard"); // 10s min warmup, <=10m acc, <=3m sigma
    let st = eng.ingest({
      lat: -6.175,
      lng: 106.827,
      accuracyM: 40,
      altitudeM: null,
      speedMps: 0,
      headingDeg: null,
      timestampMs: 0,
    });
    expect(st.stage).toBe("warming_up");

    // Feed stable 1.2m RTK-like samples from t=4s to t=13s
    for (let sec = 4; sec <= 13; sec++) {
      st = eng.ingest({
        lat: -6.175 + (sec % 2) * 0.000002,
        lng: 106.827,
        accuracyM: 1.2,
        altitudeM: 10,
        speedMps: 0,
        headingDeg: null,
        timestampMs: sec * 1000,
      });
    }
    expect(st.stage).toBe("calibrated");
    expect(st.gnssSourceHint).toContain("RTK");
  });

  it("weights accurate samples higher and rejects a distant multipath outlier", () => {
    const samples: GpsSample[] = [
      { lat: -6.175, lng: 106.827, accuracyM: 1.5, altitudeM: null, speedMps: 0, headingDeg: null, timestampMs: 1 },
      { lat: -6.175002, lng: 106.827001, accuracyM: 1.8, altitudeM: null, speedMps: 0, headingDeg: null, timestampMs: 2 },
      { lat: -6.174999, lng: 106.826999, accuracyM: 1.6, altitudeM: null, speedMps: 0, headingDeg: null, timestampMs: 3 },
      { lat: -6.175001, lng: 106.827, accuracyM: 1.7, altitudeM: null, speedMps: 0, headingDeg: null, timestampMs: 4 },
      { lat: -6.175001, lng: 106.827002, accuracyM: 1.6, altitudeM: null, speedMps: 0, headingDeg: null, timestampMs: 5 },
      // 35m multipath jump with poor accuracy
      { lat: -6.17532, lng: 106.827, accuracyM: 22.0, altitudeM: null, speedMps: 0, headingDeg: null, timestampMs: 6 },
    ];
    const patok = computeWeightedPatok(samples);
    expect(patok).not.toBeNull();
    expect(patok!.discardedCount).toBe(1);
    const errMeters = haversineMeters([106.827, -6.175], [patok!.lng, patok!.lat]);
    expect(errMeters).toBeLessThan(1.0);
  });

  it("caps benchmark offset calibration at 15 meters", () => {
    const okRes = computeBenchmarkOffset({ lat: -6.175, lng: 106.827 }, { lat: -6.17504, lng: 106.827 });
    expect(okRes.ok).toBe(true);
    const farRes = computeBenchmarkOffset({ lat: -6.175, lng: 106.827 }, { lat: -6.176, lng: 106.827 });
    expect(farRes.ok).toBe(false);
  });
});

describe("Survey File Parsers (GeoJSON, GPX, KML)", () => {
  it("parses GeoJSON Polygon", () => {
    const raw = JSON.stringify({
      type: "Feature",
      properties: { name: "Lahan A" },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [106.826, -6.175],
            [106.827, -6.175],
            [106.827, -6.176],
            [106.826, -6.175],
          ],
        ],
      },
    });
    const parsed = parseSurveyText("lahan.geojson", raw);
    expect(parsed.name).toBe("Lahan A");
    expect(parsed.points).toHaveLength(3);
  });

  it("parses GPX track", () => {
    const gpx = `<?xml version="1.0"?><gpx><trk><name>Track Sawah</name><trkseg>
      <trkpt lat="-6.1750" lon="106.8260"/>
      <trkpt lat="-6.1750" lon="106.8270"/>
      <trkpt lat="-6.1760" lon="106.8270"/>
    </trkseg></trk></gpx>`;
    const parsed = parseSurveyText("sawah.gpx", gpx);
    expect(parsed.name).toBe("Track Sawah");
    expect(parsed.points).toHaveLength(3);
  });

  it("parses KML polygon", () => {
    const kml = `<?xml version="1.0"?><kml><Document><Placemark><name>Kebun B</name><Polygon><outerBoundaryIs><LinearRing>
      <coordinates>106.826,-6.175,0 106.827,-6.175,0 106.827,-6.176,0 106.826,-6.175,0</coordinates>
    </LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>`;
    const parsed = parseSurveyText("kebun.kml", kml);
    expect(parsed.name).toBe("Kebun B");
    expect(parsed.points).toHaveLength(3);
  });
});
