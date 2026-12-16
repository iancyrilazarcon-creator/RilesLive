import { LRT2_STATIONS, LRT2Station } from '@/data/lrt2Stations';
import type { ConfirmedTrain, TrainDirection } from '@/lib/clusteringEngine';

const METERS_PER_DEG_LAT = 111132.92;
const MANILA_REF_LAT_RAD = (14.6185 * Math.PI) / 180;
const METERS_PER_DEG_LNG = 111412.84 * Math.cos(MANILA_REF_LAT_RAD);

export const STATION_ALONG_METERS: Record<string, number> = (() => {
  const map: Record<string, number> = {};
  let cumulative = 0;
  for (let i = 0; i < LRT2_STATIONS.length; i++) {
    if (i > 0) {
      const prev = LRT2_STATIONS[i - 1].coords;
      const curr = LRT2_STATIONS[i].coords;
      const dx = (curr[1] - prev[1]) * METERS_PER_DEG_LNG;
      const dy = (curr[0] - prev[0]) * METERS_PER_DEG_LAT;
      cumulative += Math.hypot(dx, dy);
    }
    map[LRT2_STATIONS[i].id] = cumulative;
  }
  return map;
})();

export interface TrainKinematicsHistory {
  emaSpeedKmh: number;
  speedVariance: number;
  sampleCount: number;
}

export interface AdaptiveETAPrediction {
  train: ConfirmedTrain;
  distanceMeters: number;
  etaMinutes: number;
  aiConfidenceScore: number;
  intermediateStops: number;
  rushHourMultiplier: number;
  effectiveEmaSpeedKmh: number;
  isAtStationNow: boolean;
}

const DEFAULT_CRUISE_SPEED_KMH = 38;
const EMA_ALPHA = 0.35; // Responsive online smoothing factor for 1-second telemetry

/**
 * Online Exponential Moving Average (EMA) + variance tracker for train speed.
 * Ignores 0 km/h station dwell ticks when updating moving cruise velocity
 * so station stops don't artificially collapse cruising speed estimates.
 */
export function updateTrainKinematics(
  prev: TrainKinematicsHistory | undefined,
  observedSpeedKmh: number,
  isStationDwell: boolean
): TrainKinematicsHistory {
  if (!prev) {
    const initialSpeed =
      observedSpeedKmh >= 12 ? observedSpeedKmh : DEFAULT_CRUISE_SPEED_KMH;
    return {
      emaSpeedKmh: initialSpeed,
      speedVariance: 4.0,
      sampleCount: 1,
    };
  }

  if (isStationDwell || observedSpeedKmh < 8) {
    return {
      ...prev,
      sampleCount: prev.sampleCount + 1,
    };
  }

  const delta = observedSpeedKmh - prev.emaSpeedKmh;
  const nextEma = prev.emaSpeedKmh + EMA_ALPHA * delta;
  const nextVariance =
    (1 - EMA_ALPHA) * (prev.speedVariance + EMA_ALPHA * delta * delta);

  return {
    emaSpeedKmh: Number(nextEma.toFixed(2)),
    speedVariance: Number(nextVariance.toFixed(2)),
    sampleCount: prev.sampleCount + 1,
  };
}

/**
 * Manila LRT-2 Rush-Hour Dwell Weighting (Asia/Manila PHT).
 * Morning peak (07:00–09:30) and evening peak (17:00–20:00) add platform
 * boarding dwell overhead per intermediate station.
 */
export function getManilaRushHourDwellWeight(nowMs: number = Date.now()): {
  secondsPerStop: number;
  multiplier: number;
} {
  const manilaHour = Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila',
      hour: 'numeric',
      hour12: false,
    }).format(new Date(nowMs))
  );

  const isMorningPeak = manilaHour >= 7 && manilaHour <= 9;
  const isEveningPeak = manilaHour >= 17 && manilaHour <= 20;

  if (isMorningPeak || isEveningPeak) {
    return { secondsPerStop: 28, multiplier: 1.25 };
  }
  return { secondsPerStop: 18, multiplier: 1.0 };
}

/**
 * Computes a 0–100% AI Confidence Score for a ConfirmedTrain based on:
 * - ST-DBSCAN cluster density (rider count or verified driver anchor)
 * - Online EMA speed stability (low velocity variance)
 * - Sensor state (live viaduct telemetry vs. Katipunan tunnel dead-reckoning)
 */
export function computeTrainAIConfidence(params: {
  passengerCount: number;
  hasVerifiedDriver: boolean;
  minPassengersThreshold: number;
  kinematics: TrainKinematicsHistory;
  status: 'MOVING' | 'STOPPED_AT_STATION' | 'IN_TUNNEL';
  tunnelElapsedSeconds?: number;
}): number {
  const {
    passengerCount,
    hasVerifiedDriver,
    minPassengersThreshold,
    kinematics,
    status,
    tunnelElapsedSeconds = 0,
  } = params;

  // 1. Cluster Density Score (up to 45 pts)
  const densityRatio = Math.min(
    1.25,
    passengerCount / Math.max(1, minPassengersThreshold)
  );
  const densityPoints = hasVerifiedDriver
    ? 45
    : Math.min(45, Math.round(densityRatio * 38));

  // 2. Kinematic Stability Score from EMA variance & sample maturity (up to 35 pts)
  const maturityBonus = Math.min(10, kinematics.sampleCount * 2);
  const stabilityPenalty = Math.min(20, Math.sqrt(kinematics.speedVariance) * 2.2);
  const stabilityPoints = Math.max(10, Math.round(25 + maturityBonus - stabilityPenalty));

  // 3. Telemetry Continuity Score (up to 20 pts; decays linearly inside Katipunan tunnel)
  let continuityPoints = 20;
  if (status === 'IN_TUNNEL') {
    continuityPoints = Math.max(6, Math.round(18 - tunnelElapsedSeconds * 0.25));
  }

  return Math.max(35, Math.min(99, densityPoints + stabilityPoints + continuityPoints));
}

/**
 * Predicts the nearest approaching train's arrival ETA using online EMA speed,
 * intermediate station count, and Manila rush-hour dwell weighting.
 */
export function predictNearestApproachingTrain(
  station: LRT2Station,
  direction: TrainDirection,
  trains: ConfirmedTrain[],
  nowMs: number = Date.now()
): AdaptiveETAPrediction | null {
  const stationMeters = STATION_ALONG_METERS[station.id] ?? 0;
  const { secondsPerStop, multiplier } = getManilaRushHourDwellWeight(nowMs);

  let best: AdaptiveETAPrediction | null = null;

  for (const train of trains) {
    if (train.direction !== direction) continue;

    const rawDelta =
      direction === 'EASTBOUND'
        ? stationMeters - train.trackDistanceMeters
        : train.trackDistanceMeters - stationMeters;

    if (rawDelta < -60) {
      continue; // Train already passed this station
    }

    const distanceMeters = Math.max(0, rawDelta);
    const isAtStationNow =
      distanceMeters <= 80 ||
      (train.status === 'STOPPED_AT_STATION' &&
        train.stoppedAtStationId === station.id);

    // Count intermediate stations between the train's current position and target station
    let intermediateStops = 0;
    for (const st of LRT2_STATIONS) {
      const stPos = STATION_ALONG_METERS[st.id] ?? 0;
      if (direction === 'EASTBOUND') {
        if (stPos > train.trackDistanceMeters + 90 && stPos < stationMeters - 90) {
          intermediateStops += 1;
        }
      } else {
        if (stPos < train.trackDistanceMeters - 90 && stPos > stationMeters + 90) {
          intermediateStops += 1;
        }
      }
    }

    const emaSpeed =
      train.emaSpeedKmh && train.emaSpeedKmh >= 12
        ? train.emaSpeedKmh
        : train.speedKmh >= 15
          ? train.speedKmh
          : DEFAULT_CRUISE_SPEED_KMH;

    const cruiseSeconds = (distanceMeters / 1000 / emaSpeed) * 3600;
    const dwellSeconds = intermediateStops * secondsPerStop;
    const totalPredictedSeconds = cruiseSeconds + dwellSeconds;

    const etaMinutes = isAtStationNow
      ? 0
      : Math.max(1, Math.round(totalPredictedSeconds / 60));

    if (!best || distanceMeters < best.distanceMeters) {
      best = {
        train,
        distanceMeters: Math.round(distanceMeters),
        etaMinutes,
        aiConfidenceScore: train.aiConfidenceScore ?? 85,
        intermediateStops,
        rushHourMultiplier: multiplier,
        effectiveEmaSpeedKmh: Math.round(emaSpeed),
        isAtStationNow,
      };
    }
  }

  return best;
}
