import { LRT2_STATIONS, LRT2Station } from '@/data/lrt2Stations';
import {
  ActivePing,
  ConfirmedTrain,
  PingRole,
  TrainDirection,
} from '@/lib/clusteringEngine';

export interface SimTrainUnit {
  id: string;
  direction: TrainDirection;
  trackDistanceMeters: number;
  speedKmh: number;
  dwellSecondsRemaining: number;
  lastDwellStationId: string | null;
  hasDriver: boolean;
}

export interface SimulatedEntity {
  id: string;
  role: PingRole;
  trainId: string | null;
  direction: TrainDirection;
  trackDistanceMeters: number;
  lateralOffsetMeters: number;
  speedKmh: number;
  alongJitterMeters: number;
  alightedTtlSeconds?: number;
}

export interface SimulatorState {
  trains: SimTrainUnit[];
  entities: SimulatedEntity[];
  nextSpawnSeq: number;
}

export interface CustomTrainOptions {
  passengerCount: number;
  direction: TrainDirection;
  hasDriver?: boolean;
}

const METERS_PER_DEG_LAT = 111132.92;
const MANILA_REF_LAT_RAD = (14.6185 * Math.PI) / 180;
const METERS_PER_DEG_LNG = 111412.84 * Math.cos(MANILA_REF_LAT_RAD);

const KATIPUNAN_TUNNEL_HALF_WIDTH_M = 620;
const STATION_DWELL_DURATION_SEC = 7;

interface TrackSegment {
  startStation: LRT2Station;
  endStation: LRT2Station;
  startMeters: number;
  endMeters: number;
  lengthMeters: number;
  bearingDeg: number;
  unitDx: number;
  unitDy: number;
}

const TRACK_DATA = (() => {
  const segments: TrackSegment[] = [];
  const stationDistances: { station: LRT2Station; meters: number }[] = [];
  let cumulative = 0;

  if (LRT2_STATIONS.length > 0) {
    stationDistances.push({ station: LRT2_STATIONS[0], meters: 0 });
  }

  for (let i = 0; i < LRT2_STATIONS.length - 1; i++) {
    const a = LRT2_STATIONS[i];
    const b = LRT2_STATIONS[i + 1];

    const ax = a.coords[1] * METERS_PER_DEG_LNG;
    const ay = a.coords[0] * METERS_PER_DEG_LAT;
    const bx = b.coords[1] * METERS_PER_DEG_LNG;
    const by = b.coords[0] * METERS_PER_DEG_LAT;

    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    const bearingDeg = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;

    segments.push({
      startStation: a,
      endStation: b,
      startMeters: cumulative,
      endMeters: cumulative + len,
      lengthMeters: len,
      bearingDeg,
      unitDx: dx / len,
      unitDy: dy / len,
    });

    cumulative += len;
    stationDistances.push({ station: b, meters: cumulative });
  }

  const katipunanEntry = stationDistances.find(
    (s) => s.station.id === 'katipunan'
  );

  return {
    segments,
    stationDistances,
    totalLengthMeters: cumulative,
    katipunanMeters: katipunanEntry ? katipunanEntry.meters : 10200,
  };
})();

function trackPositionToLatLngHeading(
  alongMeters: number,
  lateralOffsetMeters: number,
  direction: TrainDirection
): { lat: number; lng: number; heading: number } {
  const clamped = Math.max(
    0,
    Math.min(TRACK_DATA.totalLengthMeters, alongMeters)
  );
  const seg =
    TRACK_DATA.segments.find(
      (s) => clamped >= s.startMeters && clamped <= s.endMeters
    ) ?? TRACK_DATA.segments[TRACK_DATA.segments.length - 1];

  const offset = clamped - seg.startMeters;
  const perpX = -seg.unitDy;
  const perpY = seg.unitDx;

  const x =
    seg.startStation.coords[1] * METERS_PER_DEG_LNG +
    offset * seg.unitDx +
    lateralOffsetMeters * perpX;
  const y =
    seg.startStation.coords[0] * METERS_PER_DEG_LAT +
    offset * seg.unitDy +
    lateralOffsetMeters * perpY;

  const heading =
    direction === 'EASTBOUND'
      ? seg.bearingDeg
      : (seg.bearingDeg + 180) % 360;

  return {
    lat: y / METERS_PER_DEG_LAT,
    lng: x / METERS_PER_DEG_LNG,
    heading,
  };
}

function findSpacedStartPosition(
  existingTrains: SimTrainUnit[],
  direction: TrainDirection,
  seedIndex: number
): number {
  const total = TRACK_DATA.totalLengthMeters;
  const minSafeGap = 750; // > 500m ST-DBSCAN window so distinct trains never merge

  // Scan candidate positions spaced every 850m across the corridor
  const step = 850;
  const slots = Math.max(4, Math.floor((total - 600) / step));
  for (let attempt = 0; attempt < slots * 2; attempt++) {
    const slotIdx = (seedIndex + attempt) % slots;
    const candidate =
      direction === 'EASTBOUND'
        ? 300 + slotIdx * step
        : total - 300 - slotIdx * step;

    const clamped = Math.max(250, Math.min(total - 250, candidate));
    const conflict = existingTrains.some(
      (t) =>
        t.direction === direction &&
        Math.abs(t.trackDistanceMeters - clamped) < minSafeGap
    );

    if (!conflict) {
      return clamped;
    }
  }

  // Fallback offset if corridor is heavily populated
  const fallback =
    direction === 'EASTBOUND'
      ? ((seedIndex * 650) % Math.max(1000, total - 500)) + 250
      : total - 250 - ((seedIndex * 650) % Math.max(1000, total - 500));
  return Math.max(200, Math.min(total - 200, fallback));
}

function createTrainWithPassengers(params: {
  trainId: string;
  direction: TrainDirection;
  startTrackMeters: number;
  passengerCount: number;
  hasDriver: boolean;
  seqStart: number;
}): {
  train: SimTrainUnit;
  entities: SimulatedEntity[];
  nextSeq: number;
} {
  const {
    trainId,
    direction,
    startTrackMeters,
    passengerCount,
    hasDriver,
    seqStart,
  } = params;

  const initialSpeed = 38;
  const train: SimTrainUnit = {
    id: trainId,
    direction,
    trackDistanceMeters: startTrackMeters,
    speedKmh: initialSpeed,
    dwellSecondsRemaining: 0,
    lastDwellStationId: null,
    hasDriver,
  };

  const entities: SimulatedEntity[] = [];
  let seq = seqStart;

  if (hasDriver) {
    entities.push({
      id: `driver-${seq++}`,
      role: 'driver',
      trainId,
      direction,
      trackDistanceMeters: startTrackMeters,
      lateralOffsetMeters: 0,
      speedKmh: initialSpeed,
      alongJitterMeters: 0,
    });
  }

  for (let i = 0; i < passengerCount; i++) {
    const carOffset = ((i % 20) - 10) * 4.2;
    const lateralJitter = ((i % 5) - 2) * 1.5;

    entities.push({
      id: `pax-${seq++}`,
      role: 'passenger',
      trainId,
      direction,
      trackDistanceMeters: startTrackMeters,
      lateralOffsetMeters: lateralJitter,
      speedKmh: initialSpeed,
      alongJitterMeters: carOffset,
    });
  }

  return { train, entities, nextSeq: seq };
}

export function createInitialSimulatorState(): SimulatorState {
  return {
    trains: [],
    entities: [],
    nextSpawnSeq: 1,
  };
}

/**
 * Spawns a custom train with unrestricted fleet capacity (no cap on total active trains).
 * Supports any passenger count (20 to 80+ pax) and chosen direction.
 */
export function spawnCustomTrain(
  state: SimulatorState,
  options: CustomTrainOptions
): SimulatorState {
  const passengerCount = Math.max(20, Math.round(options.passengerCount));
  const direction = options.direction;
  const startTrackMeters = findSpacedStartPosition(
    state.trains,
    direction,
    state.nextSpawnSeq
  );

  const trainId = `sim-train-${state.nextSpawnSeq}`;
  const created = createTrainWithPassengers({
    trainId,
    direction,
    startTrackMeters,
    passengerCount,
    hasDriver: options.hasDriver ?? false,
    seqStart: state.nextSpawnSeq,
  });

  return {
    trains: [...state.trains, created.train],
    entities: [...state.entities, ...created.entities],
    nextSpawnSeq: created.nextSeq,
  };
}

export function spawn20CommutersOnTrain(
  state: SimulatorState,
  customCount: number = 25
): SimulatorState {
  const direction: TrainDirection =
    state.trains.length % 2 === 0 ? 'EASTBOUND' : 'WESTBOUND';
  return spawnCustomTrain(state, {
    passengerCount: customCount,
    direction,
    hasDriver: false,
  });
}

/**
 * Stackable 4-train rush-hour batch (2 Eastbound, 2 Westbound) with distinct
 * passenger loads (24, 32, 39, 46). Appends to existing trains so clicking
 * multiple times adds more active trains across the corridor.
 */
export function spawnRushHourFleet(state: SimulatorState): SimulatorState {
  const batchSpecs: {
    direction: TrainDirection;
    passengers: number;
    hasDriver: boolean;
  }[] = [
    { direction: 'EASTBOUND', passengers: 24, hasDriver: false },
    { direction: 'EASTBOUND', passengers: 39, hasDriver: true },
    { direction: 'WESTBOUND', passengers: 32, hasDriver: false },
    { direction: 'WESTBOUND', passengers: 46, hasDriver: false },
  ];

  let nextState = state;
  for (const spec of batchSpecs) {
    nextState = spawnCustomTrain(nextState, {
      passengerCount: spec.passengers,
      direction: spec.direction,
      hasDriver: spec.hasDriver,
    });
  }

  return nextState;
}

/**
 * Removes a single train from the simulator (matching by ID or nearest along-track
 * position + direction) and immediately deletes its onboard entities so
 * clusteringEngine drops that train on the next tick.
 */
export function removeTrainById(
  state: SimulatorState,
  target: Pick<ConfirmedTrain, 'id' | 'direction' | 'trackDistanceMeters'>
): SimulatorState {
  if (state.trains.length === 0) return state;

  let matchedTrain = state.trains.find((t) => t.id === target.id);

  if (!matchedTrain) {
    const sameDir = state.trains.filter(
      (t) => t.direction === target.direction
    );
    const pool = sameDir.length > 0 ? sameDir : state.trains;
    matchedTrain = pool.reduce((best, curr) =>
      Math.abs(curr.trackDistanceMeters - target.trackDistanceMeters) <
      Math.abs(best.trackDistanceMeters - target.trackDistanceMeters)
        ? curr
        : best
    );
  }

  const removeId = matchedTrain.id;
  return {
    ...state,
    trains: state.trains.filter((t) => t.id !== removeId),
    entities: state.entities.filter((e) => e.trainId !== removeId),
  };
}

/**
 * Spawns 15 street jeepney/UV Express riders along Aurora Blvd (> 65m lateral offset)
 * so the 40m viaduct geofence & ST-DBSCAN reject them as noise (-1) and purge them.
 */
export function spawnJeepneyTraffic(state: SimulatorState): SimulatorState {
  const newEntities: SimulatedEntity[] = [];
  let seq = state.nextSpawnSeq;
  const baseMeters = 4800;

  for (let i = 0; i < 15; i++) {
    newEntities.push({
      id: `jeepney-${seq++}`,
      role: 'passenger',
      trainId: null,
      direction: 'EASTBOUND',
      trackDistanceMeters: baseMeters + (i % 5) * 35,
      lateralOffsetMeters: 72 + (i % 4) * 6,
      speedKmh: 24 + (i % 6),
      alongJitterMeters: 0,
    });
  }

  return {
    ...state,
    entities: [...state.entities, ...newEntities],
    nextSpawnSeq: seq,
  };
}

/**
 * Spawns 1 verified LRT-2 train driver super-anchor on an active train.
 */
export function spawnVerifiedDriver(state: SimulatorState): SimulatorState {
  const startTrackMeters = findSpacedStartPosition(
    state.trains,
    'WESTBOUND',
    state.nextSpawnSeq
  );
  const trainId = `sim-driver-train-${state.nextSpawnSeq}`;
  const created = createTrainWithPassengers({
    trainId,
    direction: 'WESTBOUND',
    startTrackMeters,
    passengerCount: 4,
    hasDriver: true,
    seqStart: state.nextSpawnSeq,
  });

  return {
    trains: [...state.trains, created.train],
    entities: [...state.entities, ...created.entities],
    nextSpawnSeq: created.nextSeq,
  };
}

export function stepSimulationTick(
  prevState: SimulatorState,
  dtSeconds: number = 1,
  nowMs: number = Date.now()
): {
  nextSimState: SimulatorState;
  activePings: ActivePing[];
} {
  let seq = prevState.nextSpawnSeq;
  const nextTrains: SimTrainUnit[] = [];
  let nextEntities: SimulatedEntity[] = prevState.entities
    .map((e) =>
      e.alightedTtlSeconds !== undefined
        ? { ...e, alightedTtlSeconds: e.alightedTtlSeconds - dtSeconds }
        : e
    )
    .filter(
      (e) => e.alightedTtlSeconds === undefined || e.alightedTtlSeconds > 0
    );

  for (const train of prevState.trains) {
    let {
      direction,
      trackDistanceMeters,
      speedKmh,
      dwellSecondsRemaining,
      lastDwellStationId,
    } = train;

    // 1. Maintain station dwell (0 km/h)
    if (dwellSecondsRemaining > 0) {
      dwellSecondsRemaining = Math.max(0, dwellSecondsRemaining - dtSeconds);
      speedKmh = 0;
    } else {
      // 2. Cruise along LRT-2 track
      speedKmh = 36 + Math.sin(nowMs / 4000 + trackDistanceMeters / 500) * 4;
      const deltaMeters = ((speedKmh * 1000) / 3600) * dtSeconds;
      trackDistanceMeters +=
        direction === 'EASTBOUND' ? deltaMeters : -deltaMeters;

      // Turn around cleanly at Recto & Antipolo terminals
      if (trackDistanceMeters >= TRACK_DATA.totalLengthMeters) {
        trackDistanceMeters = TRACK_DATA.totalLengthMeters;
        direction = 'WESTBOUND';
        lastDwellStationId = null;
      } else if (trackDistanceMeters <= 0) {
        trackDistanceMeters = 0;
        direction = 'EASTBOUND';
        lastDwellStationId = null;
      }

      // 3. Detect arrival at an intermediate station & trigger passenger turnover
      const hitStation = TRACK_DATA.stationDistances.find(
        (s) =>
          s.station.id !== 'recto' &&
          s.station.id !== 'antipolo' &&
          s.station.id !== lastDwellStationId &&
          Math.abs(trackDistanceMeters - s.meters) <= 22
      );

      if (hitStation) {
        trackDistanceMeters = hitStation.meters;
        speedKmh = 0;
        dwellSecondsRemaining = STATION_DWELL_DURATION_SEC;
        lastDwellStationId = hitStation.station.id;

        // (a) 2–6 onboard passengers alight outside 40m geofence -> triggers RAM purge & increments purgedCount
        const trainPassengers = nextEntities.filter(
          (e) => e.trainId === train.id && e.role === 'passenger'
        );
        const maxCanAlight = Math.max(0, trainPassengers.length - 4);
        const alightCount = Math.min(
          maxCanAlight,
          2 + Math.floor(Math.random() * 5) // 2..6
        );

        if (alightCount > 0) {
          const alightingIds = new Set(
            trainPassengers.slice(0, alightCount).map((p) => p.id)
          );
          nextEntities = nextEntities.map((e) =>
            alightingIds.has(e.id)
              ? {
                  ...e,
                  trainId: null,
                  lateralOffsetMeters: 68,
                  speedKmh: 3,
                  alightedTtlSeconds: 2,
                }
              : e
          );
        }

        // (b) 3–8 new waiting commuters board within 500m -> promoted to ConfirmedPassenger
        const boardCount = 3 + Math.floor(Math.random() * 6); // 3..8
        for (let b = 0; b < boardCount; b++) {
          nextEntities.push({
            id: `pax-board-${seq++}`,
            role: 'passenger',
            trainId: train.id,
            direction,
            trackDistanceMeters,
            lateralOffsetMeters: ((b % 5) - 2) * 1.4,
            speedKmh: 0,
            alongJitterMeters: ((b % 16) - 8) * 4.0,
          });
        }
      }
    }

    const updatedTrain: SimTrainUnit = {
      ...train,
      direction,
      trackDistanceMeters,
      speedKmh,
      dwellSecondsRemaining,
      lastDwellStationId,
    };
    nextTrains.push(updatedTrain);

    // Sync all onboard entities with their train's updated position & speed
    nextEntities = nextEntities.map((e) =>
      e.trainId === train.id
        ? {
            ...e,
            direction,
            trackDistanceMeters,
            speedKmh,
          }
        : e
    );
  }

  // Advance street vehicles (jeepneys) along Aurora Blvd
  nextEntities = nextEntities.map((e) => {
    if (e.trainId !== null || e.alightedTtlSeconds !== undefined) return e;
    const step = ((e.speedKmh * 1000) / 3600) * dtSeconds;
    const nextMeters =
      (e.trackDistanceMeters + step) %
      Math.max(1000, TRACK_DATA.totalLengthMeters - 1000);
    return {
      ...e,
      trackDistanceMeters: nextMeters,
    };
  });

  // Emit ActivePings (suppressing GPS pings inside Katipunan underground tunnel zone)
  const activePings: ActivePing[] = [];
  for (const entity of nextEntities) {
    const effectiveAlong = entity.trackDistanceMeters + entity.alongJitterMeters;

    if (
      entity.trainId !== null &&
      Math.abs(effectiveAlong - TRACK_DATA.katipunanMeters) <=
        KATIPUNAN_TUNNEL_HALF_WIDTH_M
    ) {
      continue;
    }

    const { lat, lng, heading } = trackPositionToLatLngHeading(
      effectiveAlong,
      entity.lateralOffsetMeters,
      entity.direction
    );

    activePings.push({
      id: entity.id,
      lat,
      lng,
      speedKmh: entity.speedKmh,
      heading,
      role: entity.role,
      timestamp: nowMs,
    });
  }

  return {
    nextSimState: {
      trains: nextTrains,
      entities: nextEntities,
      nextSpawnSeq: seq,
    },
    activePings,
  };
}
