'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { LRT2Station } from '@/data/lrt2Stations';
import { predictNearestApproachingTrain } from '@/lib/aiPredictor';
import {
  ConfirmedTrain,
  createInitialEngineState,
  EngineState,
  runClusteringTick,
  TrainDirection,
} from '@/lib/clusteringEngine';
import {
  createInitialSimulatorState,
  removeTrainById,
  SimulatorState,
  spawnCustomTrain,
  spawnJeepneyTraffic,
  spawnRushHourFleet,
  spawnVerifiedDriver,
  stepSimulationTick,
} from '@/lib/simulator';

const LRT2Map = dynamic(() => import('@/components/LRT2Map'), {
  ssr: false,
  loading: () => (
    <div className="flex h-screen w-screen flex-col items-center justify-center bg-slate-50 text-slate-900">
      <div className="h-8 w-8 animate-spin rounded-full border-4 border-purple-700 border-t-transparent" />
      <p className="mt-3 text-sm font-medium text-slate-500">
        Loading Metro Manila LRT-2 Map...
      </p>
    </div>
  ),
});

export default function HomePage() {
  const [minPassengers, setMinPassengers] = useState<number>(20);
  const [customTrainPax, setCustomTrainPax] = useState<number>(28);
  const [customTrainDir, setCustomTrainDir] =
    useState<TrainDirection>('EASTBOUND');
  const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);
  const [isHowItWorksOpen, setIsHowItWorksOpen] = useState<boolean>(false);
  const [selectedStation, setSelectedStation] = useState<LRT2Station | null>(
    null
  );
  const [engineState, setEngineState] = useState<EngineState>(() =>
    createInitialEngineState()
  );
  const [activeEntityCount, setActiveEntityCount] = useState<number>(0);

  const simStateRef = useRef<SimulatorState>(createInitialSimulatorState());
  const engineStateRef = useRef<EngineState>(createInitialEngineState());
  const minPassengersRef = useRef<number>(minPassengers);

  useEffect(() => {
    minPassengersRef.current = minPassengers;
  }, [minPassengers]);

  useEffect(() => {
    const interval = setInterval(() => {
      const nowMs = Date.now();
      const { nextSimState, activePings } = stepSimulationTick(
        simStateRef.current,
        1,
        nowMs
      );
      simStateRef.current = nextSimState;
      setActiveEntityCount(nextSimState.entities.length);

      const tickResult = runClusteringTick(
        activePings,
        engineStateRef.current,
        {
          minPassengers: minPassengersRef.current,
          nowMs,
        }
      );

      engineStateRef.current = tickResult.nextState;
      setEngineState(tickResult.nextState);
    }, 1000);

    return () => clearInterval(interval);
  }, []);

  const approachingEastbound = useMemo(() => {
    if (!selectedStation || selectedStation.id === 'antipolo') return null;
    return predictNearestApproachingTrain(
      selectedStation,
      'EASTBOUND',
      engineState.trains
    );
  }, [selectedStation, engineState.trains]);

  const approachingWestbound = useMemo(() => {
    if (!selectedStation || selectedStation.id === 'recto') return null;
    return predictNearestApproachingTrain(
      selectedStation,
      'WESTBOUND',
      engineState.trains
    );
  }, [selectedStation, engineState.trains]);

  const handleAddRushHourBatch = () => {
    simStateRef.current = spawnRushHourFleet(simStateRef.current);
    setActiveEntityCount(simStateRef.current.entities.length);
  };

  const handleSpawnCustomTrain = () => {
    const safeCount = Math.max(20, Math.min(120, Number(customTrainPax) || 25));
    simStateRef.current = spawnCustomTrain(simStateRef.current, {
      passengerCount: safeCount,
      direction: customTrainDir,
    });
    setActiveEntityCount(simStateRef.current.entities.length);
  };

  const handleRemoveTrain = (train: ConfirmedTrain) => {
    const prevEntityCount = simStateRef.current.entities.length;
    const updatedSim = removeTrainById(simStateRef.current, train);
    const removedPingsCount = Math.max(
      0,
      prevEntityCount - updatedSim.entities.length
    );

    simStateRef.current = updatedSim;
    setActiveEntityCount(updatedSim.entities.length);

    const nextEngine: EngineState = {
      ...engineStateRef.current,
      trains: engineStateRef.current.trains.filter((t) => t.id !== train.id),
      purgedCount: engineStateRef.current.purgedCount + removedPingsCount,
    };
    engineStateRef.current = nextEngine;
    setEngineState(nextEngine);
  };

  const handleSpawnStreetNoise = () => {
    simStateRef.current = spawnJeepneyTraffic(simStateRef.current);
    setActiveEntityCount(simStateRef.current.entities.length);
  };

  const handleActivateDriverAnchor = () => {
    simStateRef.current = spawnVerifiedDriver(simStateRef.current);
    setActiveEntityCount(simStateRef.current.entities.length);
  };

  const handleResetDemo = () => {
    simStateRef.current = createInitialSimulatorState();
    const freshEngine = createInitialEngineState();
    engineStateRef.current = freshEngine;
    setEngineState(freshEngine);
    setActiveEntityCount(0);
  };

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-slate-100">
      <div className="pointer-events-none absolute top-4 left-4 right-4 z-[1000] flex flex-wrap items-start justify-between gap-3">
        <div className="pointer-events-auto flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-white/95 px-4 py-2.5 text-slate-900 shadow-lg backdrop-blur-md">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-purple-700 font-black text-white shadow-sm">
              RL
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-extrabold tracking-tight text-slate-900">
                  RilesLive
                </h1>
                <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-purple-800">
                  LRT-2 • ST-DBSCAN AI
                </span>
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                  {engineState.trains.length} Active Train
                  {engineState.trains.length === 1 ? '' : 's'}
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Real-time train tracking, powered by commuters.
              </p>
            </div>

            <button
              type="button"
              onClick={() => setIsHowItWorksOpen(true)}
              className="ml-1 rounded-xl border border-purple-200 bg-purple-50 px-3 py-1.5 text-xs font-bold text-purple-800 transition hover:bg-purple-100 active:scale-95"
            >
              How It Works
            </button>
          </div>

          <div className="inline-flex w-fit items-center gap-2 rounded-full border border-slate-200 bg-white/95 px-3.5 py-1.5 text-[11px] font-semibold text-slate-700 shadow-md backdrop-blur-md">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            <span>Zero Data Stored • Auto-Purge Active</span>
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-extrabold text-emerald-800">
              {engineState.purgedCount.toLocaleString()} wiped
            </span>
          </div>
        </div>

        <div className="pointer-events-auto flex max-h-[82vh] w-full max-w-xs flex-col rounded-2xl border border-slate-200 bg-white/95 text-slate-900 shadow-xl backdrop-blur-md">
          <div className="flex shrink-0 items-center justify-between px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-purple-700" />
              <span className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                Demo Controls
              </span>
            </div>
            <button
              type="button"
              onClick={() => setIsDrawerOpen((prev) => !prev)}
              className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-700 transition hover:bg-slate-100"
            >
              {isDrawerOpen ? 'Hide' : 'Pitch Tools'}
            </button>
          </div>

          {isDrawerOpen && (
            <div className="space-y-3 overflow-y-auto border-t border-slate-100 px-4 pb-4 pt-3">
              <button
                type="button"
                onClick={handleAddRushHourBatch}
                className="w-full rounded-xl bg-purple-700 px-3 py-2.5 text-left text-xs font-bold text-white shadow-sm transition hover:bg-purple-800 active:scale-[0.99]"
              >
                🚆 Add 4-Train Rush-Hour Batch
                <span className="block text-[10px] font-normal text-purple-100">
                  Stackable • Click repeatedly to add more trains
                </span>
              </button>

              <div className="rounded-xl border border-purple-100 bg-purple-50/60 p-2.5">
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <label
                    htmlFor="custom-train-pax"
                    className="font-semibold text-slate-700"
                  >
                    Custom Train Load:
                  </label>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={20}
                      max={120}
                      value={customTrainPax}
                      onChange={(e) =>
                        setCustomTrainPax(
                          Math.max(
                            20,
                            Math.min(120, Number(e.target.value) || 20)
                          )
                        )
                      }
                      aria-label="Custom passenger count"
                      className="w-14 rounded-md border border-purple-200 bg-white px-1.5 py-0.5 text-right text-xs font-extrabold text-purple-800"
                    />
                    <span className="text-[11px] font-bold text-purple-800">
                      pax
                    </span>
                  </div>
                </div>

                <input
                  id="custom-train-pax"
                  type="range"
                  min={20}
                  max={80}
                  value={Math.min(80, customTrainPax)}
                  onChange={(e) => setCustomTrainPax(Number(e.target.value))}
                  className="mb-2 w-full cursor-pointer accent-purple-700"
                />

                <div className="mb-2 grid grid-cols-2 gap-1 rounded-lg border border-purple-200 bg-white p-0.5 text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => setCustomTrainDir('EASTBOUND')}
                    className={`rounded-md py-1 transition ${
                      customTrainDir === 'EASTBOUND'
                        ? 'bg-purple-700 text-white'
                        : 'text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    Eastbound →
                  </button>
                  <button
                    type="button"
                    onClick={() => setCustomTrainDir('WESTBOUND')}
                    className={`rounded-md py-1 transition ${
                      customTrainDir === 'WESTBOUND'
                        ? 'bg-purple-700 text-white'
                        : 'text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    ← Westbound
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleSpawnCustomTrain}
                  className="w-full rounded-lg border border-purple-300 bg-white px-2.5 py-1.5 text-xs font-bold text-purple-800 transition hover:bg-purple-100 active:scale-[0.99]"
                >
                  ➕ Spawn Custom Train ({customTrainPax} pax)
                </button>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-2.5">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[11px] font-extrabold uppercase tracking-wide text-slate-700">
                    Active Fleet Manager
                  </span>
                  <span className="rounded-full bg-purple-100 px-2 py-0.5 text-[10px] font-extrabold text-purple-800">
                    {engineState.trains.length} active
                  </span>
                </div>

                {engineState.trains.length === 0 ? (
                  <p className="py-1.5 text-center text-[11px] text-slate-400">
                    No active trains — spawn a batch or custom train above.
                  </p>
                ) : (
                  <ul className="max-h-36 space-y-1.5 overflow-y-auto pr-0.5">
                    {engineState.trains.map((train, idx) => {
                      const paxCount = train.passengerIds.length;
                      const statusLabel =
                        train.status === 'STOPPED_AT_STATION'
                          ? `At ${train.stoppedAtStationName ?? 'Station'}`
                          : train.status === 'IN_TUNNEL'
                          ? 'In Tunnel'
                          : `${train.speedKmh} km/h`;

                      return (
                        <li
                          key={train.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px]"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-bold text-slate-800">
                              #{idx + 1}{' '}
                              {train.direction === 'EASTBOUND'
                                ? 'Eastbound →'
                                : '← Westbound'}
                            </div>
                            <div className="truncate text-[10px] text-slate-500">
                              {paxCount} pax
                              {train.driverId ? ' + Driver' : ''} • {statusLabel}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleRemoveTrain(train)}
                            title="Remove train and purge pings"
                            className="shrink-0 rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-extrabold text-rose-700 transition hover:bg-rose-100 active:scale-95"
                          >
                            ✕ Remove
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between text-xs">
                  <label
                    htmlFor="min-passengers-slider"
                    className="font-semibold text-slate-700"
                  >
                    ST-DBSCAN MinPts (N):
                  </label>
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 font-extrabold text-slate-800">
                    {minPassengers} riders
                  </span>
                </div>
                <input
                  id="min-passengers-slider"
                  type="range"
                  min={3}
                  max={20}
                  value={minPassengers}
                  onChange={(e) => setMinPassengers(Number(e.target.value))}
                  className="w-full cursor-pointer accent-purple-700"
                />
                <div className="flex justify-between text-[10px] text-slate-400">
                  <span>3 (Early Beta)</span>
                  <span>20 (Full Scale)</span>
                </div>
              </div>

              <div className="space-y-2">
                <button
                  type="button"
                  onClick={handleSpawnStreetNoise}
                  className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs font-bold text-slate-800 transition hover:bg-slate-100 active:scale-[0.99]"
                >
                  🚐 Simulate Street Traffic Noise
                  <span className="block text-[10px] font-normal text-slate-500">
                    15 Aurora Blvd jeepney pings outside 40m → purged (-1)
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleActivateDriverAnchor}
                  className="w-full rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-left text-xs font-bold text-sky-900 transition hover:bg-sky-100 active:scale-[0.99]"
                >
                  🧑‍✈️ Activate Train Driver Anchor
                  <span className="block text-[10px] font-normal text-sky-700">
                    1 verified LRT-2 operator confirms train immediately
                  </span>
                </button>
              </div>

              <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Purged Pings
                  </div>
                  <div className="text-sm font-extrabold text-emerald-700">
                    {engineState.purgedCount.toLocaleString()} wiped
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Active Pings
                  </div>
                  <div className="text-sm font-bold text-slate-700">
                    {activeEntityCount}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleResetDemo}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-100"
                >
                  Reset Simulation
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <LRT2Map
        trains={engineState.trains}
        selectedStation={selectedStation}
        onSelectStation={setSelectedStation}
      />

      {selectedStation && (
        <div
          aria-label="Station Arrival Estimates"
          className="pointer-events-auto absolute bottom-5 left-4 right-4 z-[1000] mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white/95 px-4 pt-3.5 pb-4 text-slate-900 shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-2.5">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-purple-100 px-2.5 py-0.5 text-[11px] font-bold text-purple-800">
                  Station {selectedStation.number} of 13
                </span>
                {selectedStation.isUnderground && (
                  <span className="rounded-full bg-sky-100 px-2.5 py-0.5 text-[11px] font-semibold text-sky-700">
                    Underground Station
                  </span>
                )}
              </div>
              <h2 className="mt-1 text-lg font-extrabold leading-tight text-slate-900">
                {selectedStation.name}
              </h2>
              <p className="text-xs text-slate-500">
                {selectedStation.municipality}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setSelectedStation(null)}
              aria-label="Close station sheet"
              className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-bold text-slate-600 hover:bg-slate-100"
            >
              ✕
            </button>
          </div>

          <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-3">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-extrabold uppercase tracking-wide text-purple-800">
                  Eastbound → Antipolo
                </span>
                {approachingEastbound && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                      approachingEastbound.aiConfidenceScore >= 85
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    AI Confidence {approachingEastbound.aiConfidenceScore}%
                  </span>
                )}
              </div>
              {selectedStation.id === 'antipolo' ? (
                <p className="mt-1.5 text-xs text-slate-500">
                  Eastern terminal station
                </p>
              ) : approachingEastbound ? (
                <div className="mt-1.5">
                  <div className="text-lg font-black text-slate-900">
                    {approachingEastbound.isAtStationNow
                      ? 'Arriving / Boarding'
                      : `~${approachingEastbound.etaMinutes} min`}
                  </div>
                  <div className="text-[11px] text-slate-600">
                    {(approachingEastbound.distanceMeters / 1000).toFixed(1)} km
                    away •{' '}
                    {approachingEastbound.train.status === 'IN_TUNNEL'
                      ? 'In Katipunan Tunnel'
                      : `${approachingEastbound.effectiveEmaSpeedKmh} km/h`}
                    {approachingEastbound.intermediateStops > 0
                      ? ` • ${approachingEastbound.intermediateStops} stop${
                          approachingEastbound.intermediateStops === 1 ? '' : 's'
                        }`
                      : ''}
                  </div>
                </div>
              ) : (
                <p className="mt-1.5 text-xs text-slate-500">
                  No approaching train detected yet
                </p>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/90 p-3">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-extrabold uppercase tracking-wide text-purple-800">
                  Westbound ← Recto
                </span>
                {approachingWestbound && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                      approachingWestbound.aiConfidenceScore >= 85
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    AI Confidence {approachingWestbound.aiConfidenceScore}%
                  </span>
                )}
              </div>
              {selectedStation.id === 'recto' ? (
                <p className="mt-1.5 text-xs text-slate-500">
                  Western terminal station
                </p>
              ) : approachingWestbound ? (
                <div className="mt-1.5">
                  <div className="text-lg font-black text-slate-900">
                    {approachingWestbound.isAtStationNow
                      ? 'Arriving / Boarding'
                      : `~${approachingWestbound.etaMinutes} min`}
                  </div>
                  <div className="text-[11px] text-slate-600">
                    {(approachingWestbound.distanceMeters / 1000).toFixed(1)} km
                    away •{' '}
                    {approachingWestbound.train.status === 'IN_TUNNEL'
                      ? 'In Katipunan Tunnel'
                      : `${approachingWestbound.effectiveEmaSpeedKmh} km/h`}
                    {approachingWestbound.intermediateStops > 0
                      ? ` • ${approachingWestbound.intermediateStops} stop${
                          approachingWestbound.intermediateStops === 1 ? '' : 's'
                        }`
                      : ''}
                  </div>
                </div>
              ) : (
                <p className="mt-1.5 text-xs text-slate-500">
                  No approaching train detected yet
                </p>
              )}
            </div>
          </div>

          <p className="mt-2.5 truncate text-[11px] text-slate-500">
            Adaptive EMA speed + Manila rush-hour dwell prediction • Compare
            with street transit below.
          </p>
        </div>
      )}

      {isHowItWorksOpen && (
        <div
          aria-modal="true"
          aria-labelledby="how-it-works-title"
          className="fixed inset-0 z-[2000] flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
        >
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-3xl border border-slate-200 bg-white p-6 text-slate-900 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="rounded-full bg-purple-100 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-purple-800">
                  Teens in AI Global Challenge 2027
                </span>
                <h2
                  id="how-it-works-title"
                  className="mt-1.5 text-xl font-black text-slate-900"
                >
                  How RilesLive AI Works
                </h2>
                <p className="text-xs text-slate-500">
                  Zero government APIs. Zero train hardware. 100%
                  commuter-powered.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsHowItWorksOpen(false)}
                aria-label="Close modal"
                className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-100"
              >
                ✕
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-2xl border border-purple-100 bg-purple-50/60 p-3.5">
                <div className="mb-2 flex items-center gap-2">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-purple-700 text-xs font-black text-white">
                    1
                  </span>
                  <h3 className="text-xs font-extrabold text-slate-900">
                    ST-DBSCAN Spatial-Temporal Clustering
                  </h3>
                </div>
                <p className="text-xs leading-relaxed text-slate-600">
                  Groups rider GPS pings within a <b>40m</b> viaduct geofence
                  and <b>500m</b> along-track window across time and velocity,
                  keeping trains anchored even during <b>0 km/h</b> station
                  stops.
                </p>
              </div>

              <div className="rounded-2xl border border-indigo-100 bg-indigo-50/60 p-3.5">
                <div className="mb-2 flex items-center gap-2">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-700 text-xs font-black text-white">
                    2
                  </span>
                  <h3 className="text-xs font-extrabold text-slate-900">
                    Adaptive ML ETA &amp; Confidence Predictor
                  </h3>
                </div>
                <p className="text-xs leading-relaxed text-slate-600">
                  Combines online Exponential Moving Average (EMA) cruising
                  speed with Manila rush-hour station dwell weighting to output
                  arrival times and a live <b>AI Confidence %</b> score.
                </p>
              </div>

              <div className="rounded-2xl border border-sky-100 bg-sky-50/70 p-3.5">
                <div className="mb-2 flex items-center gap-2">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-600 text-xs font-black text-white">
                    3
                  </span>
                  <h3 className="text-xs font-extrabold text-slate-900">
                    Katipunan Underground Dead-Reckoning
                  </h3>
                </div>
                <p className="text-xs leading-relaxed text-slate-600">
                  When GPS drops in the underground <b>Katipunan</b> tunnel,
                  RilesLive projects train progress along a dashed
                  dead-reckoning path toward Anonas or Santolan.
                </p>
              </div>

              <div className="rounded-2xl border border-emerald-100 bg-emerald-50/70 p-3.5">
                <div className="mb-2 flex items-center gap-2">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-600 text-xs font-black text-white">
                    4
                  </span>
                  <h3 className="text-xs font-extrabold text-slate-900">
                    Zero-Storage RAM-Only Privacy Purge
                  </h3>
                </div>
                <p className="text-xs leading-relaxed text-slate-600">
                  Street jeepneys outside the <b>40m</b> geofence and alighting
                  commuters are labeled noise (-1) and{' '}
                  <b>immediately wiped from RAM</b>—zero trip histories stored.
                </p>
              </div>
            </div>

            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setIsHowItWorksOpen(false)}
                className="rounded-xl bg-purple-700 px-5 py-2.5 text-xs font-bold text-white shadow-sm transition hover:bg-purple-800"
              >
                Got It — Back to Live Map
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
