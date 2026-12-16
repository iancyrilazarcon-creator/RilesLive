import { LRT2_STATIONS, LRT2Station } from '@/data/lrt2Stations';
import {
  computeTrainAIConfidence,
  TrainKinematicsHistory,
  updateTrainKinematics,
} from '@/lib/aiPredictor';

export type PingRole = 'passenger' | 'driver';
export type TrainDirection = 'EASTBOUND' | 'WESTBOUND';
export type TrainStatus = 'MOVING' | 'STOPPED_AT_STATION' | 'IN_TUNNEL';

export interface ActivePing {
  id: string;
  lat: number;
  lng: number;
  speedKmh: number;
  heading: number;
  role: PingRole;
  timestamp: number;
}

export interface TunnelPrediction {
  lastSeenCoords: [number, number];
  targetStationName: string;
  dottedPath: [number, number][];
  elapsedSeconds: number;
}

export interface ConfirmedTrain {
  id: string;
  lat: number;
  lng: number;
  direction: TrainDirection;
  speedKmh: number;
  trackDistanceMeters: number;
  status: TrainStatus;
  passengerIds: string[];
  driverId: string | null;
  stoppedAtStationId: string | null;
  stoppedAtStationName: string | null;
  tunnelPrediction?: TunnelPrediction;
  aiConfidenceScore: number;
  emaSpeedKmh: number;
  clusterDensityScore: number;
}

export interface EngineState {
  trains: ConfirmedTrain[];
  purgedCount: number;
  kinematicsByTrainId: Record<string, TrainKinematicsHistory>;
  tunnelMemoryByDirection: Partial<
    Record<
      TrainDirection,
      {
        enteredAtMs: number;
        entryTrackMeters: number;
        lastSeenCoords: [number, number];
        lastSpeedKmh: number;
        passengerIds: string[];
        driverId: string | null;
      }
    >
  >;
}

export interface ClusteringConfig {
  minPassengers?: number;
  nowMs?: number;
  epsSpatialAlongMeters?: number;
  epsLateralGeofenceMeters?: number;
  epsTemporalMs?: number;
}

export interface ClusteringTickResult {
  nextState: EngineState;
  confirmedTrains: ConfirmedTrain[];
  purgedThisTick: number;
}

const METERS_PER_DEG_LAT = 111132.92;
const MANILA_REF_LAT_RAD = (14.6185 * Math.PI) / 180;
const METERS_PER_DEG_LNG = 111412.84 * Math.cos(MANILA_REF_LAT_RAD);

const DEFAULT_EPS_ALONG_METERS = 500;
const DEFAULT_EPS_LATERAL_METERS = 40;
const DEFAULT_EPS_TEMPORAL_MS = 12_000;
const KATIPUNAN_TUNNEL_ZONE_METERS = 700;
const MAX_TUNNEL_DEAD_RECKONING_SEC = 55;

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

const TRACK_GEOMETRY = (() => {
  const segments: TrackSegment[] = [];
  const stationDistances = new Map<string, number>();
  let cumulative = 0;

  if (LRT2_STATIONS.length > 0) {
    stationDistances.set(LRT2_STATIONS[0].id, 0);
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
    stationDistances.set(b.id, cumulative);
  }

  return { segments, totalLengthMeters: cumulative, stationDistances };
})();

interface ProjectedPing {
  ping: ActivePing;
  alongTrackMeters: number;
  lateralDistanceMeters: number;
  direction: TrainDirection;
  stDbscanLabel: number;
  anchoredTrainId?: string;
}

function projectPingOntoTrack(
  ping: ActivePing,
  epsLateralMeters: number
): ProjectedPing | null {
  const px = ping.lng * METERS_PER_DEG_LNG;
  const py = ping.lat * METERS_PER_DEG_LAT;

  let bestLateral = Infinity;
  let bestAlong = 0;
  let bestSegmentBearing = 90;

  for (const seg of TRACK_GEOMETRY.segments) {
    const ax = seg.startStation.coords[1] * METERS_PER_DEG_LNG;
    const ay = seg.startStation.coords[0] * METERS_PER_DEG_LAT;

    const relX = px - ax;
    const relY = py - ay;
    const proj = Math.max(
      0,
      Math.min(seg.lengthMeters, relX * seg.unitDx + relY * seg.unitDy)
    );

    const closestX = ax + proj * seg.unitDx;
    const closestY = ay + proj * seg.unitDy;
    const lateral = Math.hypot(px - closestX, py - closestY);

    if (lateral < bestLateral) {
      bestLateral = lateral;
      bestAlong = seg.startMeters + proj;
      bestSegmentBearing = seg.bearingDeg;
    }
  }

  if (bestLateral > epsLateralMeters) {
    return null;
  }

  const angleDiff = Math.abs(
    ((ping.heading - bestSegmentBearing + 540) % 360) - 180
  );
  const direction: TrainDirection = angleDiff <= 90 ? 'EASTBOUND' : 'WESTBOUND';

  return {
    ping,
    alongTrackMeters: bestAlong,
    lateralDistanceMeters: bestLateral,
    direction,
    stDbscanLabel: -1,
  };
}

function getLatLngAtTrackMeters(alongMeters: number): [number, number] {
  const clamped = Math.max(
    0,
    Math.min(TRACK_GEOMETRY.totalLengthMeters, alongMeters)
  );
  const seg =
    TRACK_GEOMETRY.segments.find(
      (s) => clamped >= s.startMeters && clamped <= s.endMeters
    ) ?? TRACK_GEOMETRY.segments[TRACK_GEOMETRY.segments.length - 1];

  const offset = clamped - seg.startMeters;
  const x =
    seg.startStation.coords[1] * METERS_PER_DEG_LNG + offset * seg.unitDx;
  const y =
    seg.startStation.coords[0] * METERS_PER_DEG_LAT + offset * seg.unitDy;

  return [y / METERS_PER_DEG_LAT, x / METERS_PER_DEG_LNG];
}

function findNearbyStation(
  alongMeters: number,
  toleranceMeters: number = 55
): LRT2Station | null {
  for (const station of LRT2_STATIONS) {
    const stMeters = TRACK_GEOMETRY.stationDistances.get(station.id);
    if (
      stMeters !== undefined &&
      Math.abs(alongMeters - stMeters) <= toleranceMeters
    ) {
      return station;
    }
  }
  return null;
}

/**
 * ST-DBSCAN with Station-Stop Persistence:
 * - Already-confirmed trains bypass moving speed minimums during station dwells (0 km/h)
 *   and stay pinned on the map as long as >= 1 passenger or 1 verified driver remains onboard.
 * - New clusters require >= minPoints riders (or 1 verified driver) inside the 40m viaduct
 *   and 500m along-track window.
 */
function runSTDBSCANWithPersistence(
  candidates: ProjectedPing[],
  prevTrains: ConfirmedTrain[],
  minPoints: number,
  epsAlongMeters: number,
  epsTemporalMs: number
): {
  clusters: {
    trainId: string;
    members: ProjectedPing[];
  }[];
} {
  const visited = new Array<boolean>(candidates.length).fill(false);
  const clusters: { trainId: string; members: ProjectedPing[] }[] = [];
  let clusterId = 0;

  // Step A: Re-anchor existing ConfirmedTrains first so station stops (0 km/h) never drop
  const activePrevTrains = prevTrains.filter((t) => t.status !== 'IN_TUNNEL');
  for (const prevTrain of activePrevTrains) {
    const prevMemberSet = new Set<string>([
      ...prevTrain.passengerIds,
      ...(prevTrain.driverId ? [prevTrain.driverId] : []),
    ]);

    const attachedIndices: number[] = [];
    for (let i = 0; i < candidates.length; i++) {
      if (visited[i]) continue;
      const c = candidates[i];
      if (c.direction !== prevTrain.direction) continue;

      const alongDelta = Math.abs(
        c.alongTrackMeters - prevTrain.trackDistanceMeters
      );
      if (alongDelta > epsAlongMeters) continue;

      // Match existing onboard passengers/driver OR newly boarded platform commuters within 500m
      const isExistingOccupant = prevMemberSet.has(c.ping.id);
      const isBoardingNearby =
        alongDelta <= 260 &&
        Math.abs(c.ping.speedKmh - prevTrain.speedKmh) <= 18;

      if (isExistingOccupant || isBoardingNearby) {
        attachedIndices.push(i);
      }
    }

    // Keep ConfirmedTrain pinned as long as passengerCount >= 1 or hasVerifiedDriver === true
    if (attachedIndices.length >= 1) {
      const members: ProjectedPing[] = [];
      for (const idx of attachedIndices) {
        visited[idx] = true;
        candidates[idx].stDbscanLabel = clusterId;
        candidates[idx].anchoredTrainId = prevTrain.id;
        members.push(candidates[idx]);
      }
      clusters.push({ trainId: prevTrain.id, members });
      clusterId += 1;
    }
  }

  // Step B: Discover brand-new trains via ST-DBSCAN on remaining unattached pings
  const getNeighbors = (idx: number): number[] => {
    const origin = candidates[idx];
    const neighbors: number[] = [];

    for (let j = 0; j < candidates.length; j++) {
      if (visited[j] && candidates[j].stDbscanLabel !== -1) continue;
      const target = candidates[j];
      if (origin.direction !== target.direction) continue;

      const spatialDelta = Math.abs(
        origin.alongTrackMeters - target.alongTrackMeters
      );
      if (spatialDelta > epsAlongMeters) continue;

      const temporalDelta = Math.abs(
        origin.ping.timestamp - target.ping.timestamp
      );
      if (temporalDelta > epsTemporalMs) continue;

      const speedDelta = Math.abs(origin.ping.speedKmh - target.ping.speedKmh);
      if (speedDelta > 18) continue;

      neighbors.push(j);
    }

    return neighbors;
  };

  for (let i = 0; i < candidates.length; i++) {
    if (visited[i]) continue;
    visited[i] = true;

    const neighbors = getNeighbors(i);
    const hasDriverInNeighborhood = neighbors.some(
      (nIdx) => candidates[nIdx].ping.role === 'driver'
    );

    if (neighbors.length < minPoints && !hasDriverInNeighborhood) {
      candidates[i].stDbscanLabel = -1;
      continue;
    }

    const currentCluster: ProjectedPing[] = [];
    const queue = [...neighbors];
    candidates[i].stDbscanLabel = clusterId;
    currentCluster.push(candidates[i]);

    while (queue.length > 0) {
      const currentIdx = queue.shift()!;
      if (!visited[currentIdx]) {
        visited[currentIdx] = true;
        const subNeighbors = getNeighbors(currentIdx);
        const subHasDriver = subNeighbors.some(
          (nIdx) => candidates[nIdx].ping.role === 'driver'
        );
        if (subNeighbors.length >= minPoints || subHasDriver) {
          for (const sn of subNeighbors) {
            if (!queue.includes(sn) && candidates[sn].stDbscanLabel === -1) {
              queue.push(sn);
            }
          }
        }
      }

      if (candidates[currentIdx].stDbscanLabel === -1) {
        candidates[currentIdx].stDbscanLabel = clusterId;
        currentCluster.push(candidates[currentIdx]);
      }
    }

    const driver = currentCluster.find((c) => c.ping.role === 'driver');
    const dir = currentCluster[0].direction.toLowerCase();
    const firstPingId = currentCluster[0].ping.id;
    const newTrainId = driver
      ? `train-driver-${driver.ping.id}`
      : `train-${dir}-${firstPingId}`;

    clusters.push({ trainId: newTrainId, members: currentCluster });
    clusterId += 1;
  }

  return { clusters };
}

export function createInitialEngineState(): EngineState {
  return {
    trains: [],
    purgedCount: 0,
    kinematicsByTrainId: {},
    tunnelMemoryByDirection: {},
  };
}

export function runClusteringTick(
  activePings: ActivePing[],
  prevState: EngineState,
  config: ClusteringConfig = {}
): ClusteringTickResult {
  const minPassengers = config.minPassengers ?? 20;
  const nowMs = config.nowMs ?? Date.now();
  const epsAlongMeters =
    config.epsSpatialAlongMeters ?? DEFAULT_EPS_ALONG_METERS;
  const epsLateralMeters =
    config.epsLateralGeofenceMeters ?? DEFAULT_EPS_LATERAL_METERS;
  const epsTemporalMs = config.epsTemporalMs ?? DEFAULT_EPS_TEMPORAL_MS;

  const onTrackCandidates: ProjectedPing[] = [];
  let purgedThisTick = 0;

  // Step 1: Viaduct Geofence Projection — reject off-corridor pings immediately
  for (const ping of activePings) {
    if (nowMs - ping.timestamp > epsTemporalMs) {
      purgedThisTick += 1;
      continue;
    }

    const projected = projectPingOntoTrack(ping, epsLateralMeters);
    if (!projected) {
      purgedThisTick += 1;
    } else {
      onTrackCandidates.push(projected);
    }
  }

  // Step 2: Run ST-DBSCAN with active station-stop persistence
  const { clusters } = runSTDBSCANWithPersistence(
    onTrackCandidates,
    prevState.trains,
    minPassengers,
    epsAlongMeters,
    epsTemporalMs
  );

  for (const candidate of onTrackCandidates) {
    if (candidate.stDbscanLabel === -1) {
      purgedThisTick += 1;
    }
  }

  const nextKinematics: Record<string, TrainKinematicsHistory> = {
    ...prevState.kinematicsByTrainId,
  };
  const nextTunnelMemory = { ...prevState.tunnelMemoryByDirection };
  const confirmedTrains: ConfirmedTrain[] = [];

  const katipunanMeters =
    TRACK_GEOMETRY.stationDistances.get('katipunan') ?? 10200;

  // Step 3: Materialize ConfirmedTrain objects
  for (const { trainId, members } of clusters) {
    const direction = members[0].direction;
    const passengerIds = members
      .filter((c) => c.ping.role === 'passenger')
      .map((c) => c.ping.id);
    const driver = members.find((c) => c.ping.role === 'driver') ?? null;

    if (passengerIds.length === 0 && !driver) {
      continue;
    }

    const avgAlongMeters =
      members.reduce((sum, c) => sum + c.alongTrackMeters, 0) / members.length;
    const avgSpeedKmh =
      members.reduce((sum, c) => sum + c.ping.speedKmh, 0) / members.length;

    const [lat, lng] = getLatLngAtTrackMeters(avgAlongMeters);
    const nearbyStation = findNearbyStation(avgAlongMeters, 55);
    const isStoppedAtStation = avgSpeedKmh < 5 && nearbyStation !== null;

    const status: TrainStatus = isStoppedAtStation
      ? 'STOPPED_AT_STATION'
      : 'MOVING';

    const kinematics = updateTrainKinematics(
      nextKinematics[trainId],
      avgSpeedKmh,
      isStoppedAtStation
    );
    nextKinematics[trainId] = kinematics;

    const aiConfidenceScore = computeTrainAIConfidence({
      passengerCount: passengerIds.length,
      hasVerifiedDriver: Boolean(driver),
      minPassengersThreshold: minPassengers,
      kinematics,
      status,
    });

    const clusterDensityScore = Number(
      Math.min(1, members.length / Math.max(1, minPassengers)).toFixed(2)
    );

    confirmedTrains.push({
      id: trainId,
      lat,
      lng,
      direction,
      speedKmh: isStoppedAtStation ? 0 : Math.round(avgSpeedKmh),
      trackDistanceMeters: Math.round(avgAlongMeters),
      status,
      passengerIds,
      driverId: driver ? driver.ping.id : null,
      stoppedAtStationId: isStoppedAtStation ? nearbyStation!.id : null,
      stoppedAtStationName: isStoppedAtStation ? nearbyStation!.name : null,
      aiConfidenceScore,
      emaSpeedKmh: kinematics.emaSpeedKmh,
      clusterDensityScore,
    });

    if (
      Math.abs(avgAlongMeters - katipunanMeters) <=
      KATIPUNAN_TUNNEL_ZONE_METERS + 150
    ) {
      nextTunnelMemory[direction] = {
        enteredAtMs: nowMs,
        entryTrackMeters: avgAlongMeters,
        lastSeenCoords: [lat, lng],
        lastSpeedKmh: Math.max(28, kinematics.emaSpeedKmh),
        passengerIds,
        driverId: driver ? driver.ping.id : null,
      };
    } else if (
      Math.abs(avgAlongMeters - katipunanMeters) >
      KATIPUNAN_TUNNEL_ZONE_METERS + 350
    ) {
      delete nextTunnelMemory[direction];
    }
  }

  // Step 4: Katipunan Underground Tunnel Dead-Reckoning
  (['EASTBOUND', 'WESTBOUND'] as TrainDirection[]).forEach((dir) => {
    const hasLiveClusterNearKatipunan = confirmedTrains.some(
      (t) =>
        t.direction === dir &&
        Math.abs(t.trackDistanceMeters - katipunanMeters) <=
          KATIPUNAN_TUNNEL_ZONE_METERS + 250
    );

    const tunnelMem = nextTunnelMemory[dir];
    if (!hasLiveClusterNearKatipunan && tunnelMem) {
      const elapsedSeconds = (nowMs - tunnelMem.enteredAtMs) / 1000;
      if (elapsedSeconds <= MAX_TUNNEL_DEAD_RECKONING_SEC) {
        const speedMps = (tunnelMem.lastSpeedKmh * 1000) / 3600;
        const projectedMeters =
          dir === 'EASTBOUND'
            ? tunnelMem.entryTrackMeters + speedMps * elapsedSeconds
            : tunnelMem.entryTrackMeters - speedMps * elapsedSeconds;

        const [estLat, estLng] = getLatLngAtTrackMeters(projectedMeters);
        const targetStationName =
          dir === 'EASTBOUND' ? 'Santolan' : 'Anonas';
        const targetStationId =
          dir === 'EASTBOUND' ? 'santolan' : 'anonas';
        const targetStationMeters =
          TRACK_GEOMETRY.stationDistances.get(targetStationId) ??
          projectedMeters;
        const targetCoords = getLatLngAtTrackMeters(targetStationMeters);

        const tunnelTrainId = `train-tunnel-${dir.toLowerCase()}`;
        const kinematics =
          nextKinematics[tunnelTrainId] ?? {
            emaSpeedKmh: tunnelMem.lastSpeedKmh,
            speedVariance: 6.0,
            sampleCount: 4,
          };

        const aiConfidenceScore = computeTrainAIConfidence({
          passengerCount: tunnelMem.passengerIds.length,
          hasVerifiedDriver: Boolean(tunnelMem.driverId),
          minPassengersThreshold: minPassengers,
          kinematics,
          status: 'IN_TUNNEL',
          tunnelElapsedSeconds: elapsedSeconds,
        });

        confirmedTrains.push({
          id: tunnelTrainId,
          lat: estLat,
          lng: estLng,
          direction: dir,
          speedKmh: Math.round(tunnelMem.lastSpeedKmh),
          trackDistanceMeters: Math.round(projectedMeters),
          status: 'IN_TUNNEL',
          passengerIds: tunnelMem.passengerIds,
          driverId: tunnelMem.driverId,
          stoppedAtStationId: null,
          stoppedAtStationName: null,
          tunnelPrediction: {
            lastSeenCoords: tunnelMem.lastSeenCoords,
            targetStationName,
            dottedPath: [
              tunnelMem.lastSeenCoords,
              [estLat, estLng],
              targetCoords,
            ],
            elapsedSeconds,
          },
          aiConfidenceScore,
          emaSpeedKmh: tunnelMem.lastSpeedKmh,
          clusterDensityScore: Number(
            Math.min(
              1,
              Math.max(1, tunnelMem.passengerIds.length) /
                Math.max(1, minPassengers)
            ).toFixed(2)
          ),
        });
      } else {
        delete nextTunnelMemory[dir];
      }
    }
  });

  return {
    nextState: {
      trains: confirmedTrains,
      purgedCount: prevState.purgedCount + purgedThisTick,
      kinematicsByTrainId: nextKinematics,
      tunnelMemoryByDirection: nextTunnelMemory,
    },
    confirmedTrains,
    purgedThisTick,
  };
}
