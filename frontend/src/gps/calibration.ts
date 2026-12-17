import { haversineMeters } from "./geodesy";

export type CalibrationPresetKey = "rtk" | "precise" | "standard" | "free";

export interface CalibrationPreset {
  key: CalibrationPresetKey;
  label: string;
  description: string;
  maxAccuracyM: number;
  minWarmupSec: number;
  maxSigmaM: number;
  minStableSamples: number;
}

export const CALIBRATION_PRESETS: Record<CalibrationPresetKey, CalibrationPreset> = {
  rtk: {
    key: "rtk",
    label: "Ultra / RTK (≤ 2m)",
    description: "Untuk receiver GNSS/RTK eksternal (Android Mock Location) atau langit terbuka sempurna",
    maxAccuracyM: 2.0,
    minWarmupSec: 10,
    maxSigmaM: 0.8,
    minStableSamples: 5,
  },
  precise: {
    key: "precise",
    label: "Presisi Tanah (≤ 5m)",
    description: "Direkomendasikan untuk pengukuran batas tanah dengan GPS HP terkalibrasi",
    maxAccuracyM: 5.0,
    minWarmupSec: 15,
    maxSigmaM: 1.5,
    minStableSamples: 6,
  },
  standard: {
    key: "standard",
    label: "Standar (≤ 10m)",
    description: "Untuk area berkanopi/permukiman padat saat sinyal satelit terbatas",
    maxAccuracyM: 10.0,
    minWarmupSec: 10,
    maxSigmaM: 3.0,
    minStableSamples: 5,
  },
  free: {
    key: "free",
    label: "Cepat / Bebas (≤ 25m)",
    description: "Kalibrasi singkat untuk pemetaan indikatif cepat",
    maxAccuracyM: 25.0,
    minWarmupSec: 5,
    maxSigmaM: 8.0,
    minStableSamples: 3,
  },
};

export interface GpsSample {
  lat: number;
  lng: number;
  accuracyM: number;
  altitudeM: number | null;
  speedMps: number | null;
  headingDeg: number | null;
  timestampMs: number;
}

export interface CalibrationOffset {
  dLat: number;
  dLng: number;
  offsetMeters: number;
}

export type CalibrationStage = "idle" | "warming_up" | "converging" | "calibrated";

export interface CalibrationState {
  stage: CalibrationStage;
  elapsedSec: number;
  warmupProgressPct: number;
  sampleCount: number;
  acceptedCount: number;
  latestAccuracyM: number | null;
  bestAccuracyM: number | null;
  jitterSigmaM: number | null;
  gnssSourceHint: string;
  offset: CalibrationOffset | null;
  latestFix: GpsSample | null;
}

const COLD_START_DISCARD_MS = 3000;
const ROLLING_WINDOW_SIZE = 10;
export const MAX_BENCHMARK_OFFSET_M = 15;

export function applyOffset(sample: GpsSample, offset: CalibrationOffset | null): GpsSample {
  if (!offset) return sample;
  return {
    ...sample,
    lat: sample.lat + offset.dLat,
    lng: sample.lng + offset.dLng,
  };
}

export function computeBenchmarkOffset(
  measured: { lat: number; lng: number },
  knownRef: { lat: number; lng: number }
): { ok: true; offset: CalibrationOffset } | { ok: false; error: string } {
  const dist = haversineMeters([measured.lng, measured.lat], [knownRef.lng, knownRef.lat]);
  if (dist > MAX_BENCHMARK_OFFSET_M) {
    return {
      ok: false,
      error: `Jarak titik referensi terlalu jauh (${dist.toFixed(1)}m > batas aman ${MAX_BENCHMARK_OFFSET_M}m). Berdiri lebih dekat ke patok referensi.`,
    };
  }
  return {
    ok: true,
    offset: {
      dLat: knownRef.lat - measured.lat,
      dLng: knownRef.lng - measured.lng,
      offsetMeters: Math.round(dist * 100) / 100,
    },
  };
}

export class CalibrationEngine {
  private preset: CalibrationPreset;
  private startedAtMs: number | null = null;
  private totalSamples = 0;
  private acceptedWindow: GpsSample[] = [];
  private bestAccuracyM: number | null = null;
  private offset: CalibrationOffset | null = null;
  private latestFix: GpsSample | null = null;

  constructor(presetKey: CalibrationPresetKey = "precise") {
    this.preset = CALIBRATION_PRESETS[presetKey];
  }

  setPreset(presetKey: CalibrationPresetKey) {
    this.preset = CALIBRATION_PRESETS[presetKey];
    this.acceptedWindow = [];
  }

  setOffset(offset: CalibrationOffset | null) {
    this.offset = offset;
  }

  reset(startTimeMs?: number) {
    this.startedAtMs = startTimeMs ?? null;
    this.totalSamples = 0;
    this.acceptedWindow = [];
    this.bestAccuracyM = null;
    this.latestFix = null;
  }

  ingest(raw: GpsSample): CalibrationState {
    if (this.startedAtMs === null) {
      this.startedAtMs = raw.timestampMs;
    }
    this.totalSamples++;
    const adjusted = applyOffset(raw, this.offset);
    this.latestFix = adjusted;

    if (this.bestAccuracyM === null || raw.accuracyM < this.bestAccuracyM) {
      this.bestAccuracyM = raw.accuracyM;
    }

    const elapsedMs = Math.max(0, raw.timestampMs - this.startedAtMs);
    const elapsedSec = elapsedMs / 1000;

    // Buang cold-start fix awal (sering berasal dari cache Wi-Fi/BTS)
    if (elapsedMs < COLD_START_DISCARD_MS) {
      return this.snapshot("warming_up", elapsedSec);
    }

    if (raw.accuracyM <= this.preset.maxAccuracyM) {
      this.acceptedWindow.push(adjusted);
      if (this.acceptedWindow.length > ROLLING_WINDOW_SIZE) {
        this.acceptedWindow.shift();
      }
    }

    const sigma = this.computeRadialSigma();
    const calibrated =
      elapsedSec >= this.preset.minWarmupSec &&
      this.acceptedWindow.length >= this.preset.minStableSamples &&
      raw.accuracyM <= this.preset.maxAccuracyM &&
      sigma !== null &&
      sigma <= this.preset.maxSigmaM;

    return this.snapshot(calibrated ? "calibrated" : "converging", elapsedSec, sigma);
  }

  private computeRadialSigma(): number | null {
    if (this.acceptedWindow.length < 3) return null;
    let sumLat = 0;
    let sumLng = 0;
    for (const s of this.acceptedWindow) {
      sumLat += s.lat;
      sumLng += s.lng;
    }
    const meanLat = sumLat / this.acceptedWindow.length;
    const meanLng = sumLng / this.acceptedWindow.length;

    let sumSq = 0;
    for (const s of this.acceptedWindow) {
      const d = haversineMeters([meanLng, meanLat], [s.lng, s.lat]);
      sumSq += d * d;
    }
    return Math.sqrt(sumSq / this.acceptedWindow.length);
  }

  private snapshot(stage: CalibrationStage, elapsedSec: number, sigma: number | null = null): CalibrationState {
    const latestAcc = this.latestFix?.accuracyM ?? null;
    let gnssHint = "Menunggu sinyal GNSS...";
    if (latestAcc !== null) {
      if (latestAcc <= 1.5) gnssHint = "GNSS Eksternal / RTK Terdeteksi";
      else if (latestAcc <= 5.0) gnssHint = "GPS Presisi Tinggi";
      else if (latestAcc <= 12.0) gnssHint = "GPS Standar Perangkat";
      else gnssHint = "Sinyal Lemah / Terhalang";
    }

    const pct = Math.min(100, Math.round((elapsedSec / Math.max(1, this.preset.minWarmupSec)) * 100));
    return {
      stage,
      elapsedSec: Math.round(elapsedSec * 10) / 10,
      warmupProgressPct: pct,
      sampleCount: this.totalSamples,
      acceptedCount: this.acceptedWindow.length,
      latestAccuracyM: latestAcc !== null ? Math.round(latestAcc * 100) / 100 : null,
      bestAccuracyM: this.bestAccuracyM !== null ? Math.round(this.bestAccuracyM * 100) / 100 : null,
      jitterSigmaM: sigma !== null ? Math.round(sigma * 100) / 100 : null,
      gnssSourceHint: gnssHint,
      offset: this.offset,
      latestFix: this.latestFix,
    };
  }
}

export interface WeightedPatokResult {
  lng: number;
  lat: number;
  avgAccuracyM: number;
  bestAccuracyM: number;
  spreadM: number;
  sampleCount: number;
  discardedCount: number;
}

/**
 * Inverse-variance weighted averaging for a stationary land corner (Mode Patok Sudut).
 * Rejects spatial outliers (> 2σ) before final averaging to suppress handheld GPS multipath drift.
 */
export function computeWeightedPatok(samples: GpsSample[]): WeightedPatokResult | null {
  if (samples.length === 0) return null;

  const weightedMean = (list: GpsSample[]) => {
    let wSum = 0;
    let latSum = 0;
    let lngSum = 0;
    for (const s of list) {
      const acc = Math.max(s.accuracyM, 0.2);
      const w = 1 / (acc * acc);
      wSum += w;
      latSum += s.lat * w;
      lngSum += s.lng * w;
    }
    return { lat: latSum / wSum, lng: lngSum / wSum };
  };

  const initial = weightedMean(samples);
  let kept = samples;
  let discardedCount = 0;

  if (samples.length >= 4) {
    const dists = samples.map((s) => haversineMeters([initial.lng, initial.lat], [s.lng, s.lat]));
    const meanD = dists.reduce((a, b) => a + b, 0) / dists.length;
    const stdD = Math.sqrt(dists.reduce((a, d) => a + (d - meanD) * (d - meanD), 0) / dists.length);
    const cutoff = Math.max(meanD + 2 * stdD, 2.5);
    const filtered = samples.filter((_, i) => dists[i] <= cutoff);
    if (filtered.length >= 2) {
      discardedCount = samples.length - filtered.length;
      kept = filtered;
    }
  }

  const finalCenter = weightedMean(kept);
  const accs = kept.map((s) => s.accuracyM);
  const avgAccuracyM = accs.reduce((a, b) => a + b, 0) / accs.length;
  const bestAccuracyM = Math.min(...accs);
  const spreadM = Math.max(...kept.map((s) => haversineMeters([finalCenter.lng, finalCenter.lat], [s.lng, s.lat])));

  return {
    lng: finalCenter.lng,
    lat: finalCenter.lat,
    avgAccuracyM: Math.round(avgAccuracyM * 100) / 100,
    bestAccuracyM: Math.round(bestAccuracyM * 100) / 100,
    spreadM: Math.round(spreadM * 100) / 100,
    sampleCount: kept.length,
    discardedCount,
  };
}
