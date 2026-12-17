import { haversineMeters } from "./geodesy";

export interface KalmanResult {
  lat: number;
  lng: number;
  estimatedAccuracyM: number;
  rejected: boolean;
  reason?: string;
}

/**
 * 2D adaptive Kalman filter for handheld/RTK GPS walk-around land surveys.
 * Variance tracks position uncertainty in m²; process noise scales with walking speed Q (m/s).
 */
export class KalmanFilter2D {
  private readonly qMps: number;
  private readonly maxSpeedMps: number;
  private lat = 0;
  private lng = 0;
  private variance = -1; // uninitialized
  private lastTimestampMs = 0;

  constructor(opts?: { processNoiseMps?: number; maxSpeedMps?: number }) {
    this.qMps = opts?.processNoiseMps ?? 1.8;
    this.maxSpeedMps = opts?.maxSpeedMps ?? 15.0; // >54 km/h dianggap lonjakan GPS saat berjalan
  }

  reset() {
    this.variance = -1;
    this.lastTimestampMs = 0;
  }

  process(lat: number, lng: number, accuracyM: number, timestampMs: number): KalmanResult {
    const clampedAcc = Math.max(accuracyM, 0.2);

    if (this.variance < 0) {
      this.lat = lat;
      this.lng = lng;
      this.variance = clampedAcc * clampedAcc;
      this.lastTimestampMs = timestampMs;
      return {
        lat,
        lng,
        estimatedAccuracyM: clampedAcc,
        rejected: false,
      };
    }

    const dtSec = Math.max(0.05, (timestampMs - this.lastTimestampMs) / 1000);
    const jumpMeters = haversineMeters([this.lng, this.lat], [lng, lat]);
    const impliedSpeed = jumpMeters / dtSec;

    // Tolak lonjakan ekstrem GPS (multipath / cell-tower glitch)
    if (jumpMeters > 25 && impliedSpeed > this.maxSpeedMps) {
      return {
        lat: this.lat,
        lng: this.lng,
        estimatedAccuracyM: Math.sqrt(this.variance),
        rejected: true,
        reason: `Lonjakan GPS ${jumpMeters.toFixed(1)}m (${impliedSpeed.toFixed(1)} m/s) ditolak`,
      };
    }

    // Predict step: tingkatkan ketidakpastian sebanding waktu tempuh
    this.variance += dtSec * this.qMps * this.qMps;
    this.lastTimestampMs = timestampMs;

    // Measurement update: Kalman gain K = P / (P + R)
    const r = clampedAcc * clampedAcc;
    const k = this.variance / (this.variance + r);

    this.lat += k * (lat - this.lat);
    this.lng += k * (lng - this.lng);
    this.variance *= 1 - k;

    return {
      lat: this.lat,
      lng: this.lng,
      estimatedAccuracyM: Math.sqrt(this.variance),
      rejected: false,
    };
  }
}
