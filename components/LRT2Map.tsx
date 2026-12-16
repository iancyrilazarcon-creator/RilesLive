'use client';

import React, { useEffect, useState } from 'react';
import {
  MapContainer,
  TileLayer,
  Polyline,
  Marker,
  Popup,
  Tooltip,
  ZoomControl,
  useMap,
  useMapEvents,
} from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  LRT2_STATIONS,
  LRT2_TRACK_PATH,
  LRT2_MAP_CENTER,
  LRT2Station,
} from '@/data/lrt2Stations';
import { ConfirmedTrain } from '@/lib/clusteringEngine';

interface LRT2MapProps {
  trains: ConfirmedTrain[];
  selectedStation: LRT2Station | null;
  onSelectStation: (station: LRT2Station | null) => void;
}

// Approximates a ~40m real-world corridor width at Metro Manila latitude (~14.6° N)
function getBufferPixelWeight(zoom: number): number {
  const metersPerPixel =
    (40075016.686 * Math.cos((14.62 * Math.PI) / 180)) / Math.pow(2, zoom + 8);
  const pixelWidth = 40 / metersPerPixel;
  return Math.max(12, Math.min(pixelWidth, 64));
}

function createStationIcon(
  station: LRT2Station,
  isSelected: boolean
): L.DivIcon {
  const isUnderground = station.isUnderground;
  const ringStyle = isSelected
    ? 'box-shadow: 0 0 0 5px rgba(126, 34, 206, 0.35), 0 4px 12px rgba(15, 23, 42, 0.45); transform: scale(1.15);'
    : '';

  const badgeHtml = isUnderground
    ? `<div style="
        width: 28px;
        height: 28px;
        border-radius: 9999px;
        background-color: #0284c7;
        border: 3px solid #ffffff;
        color: #ffffff;
        font-weight: 800;
        font-size: 11px;
        display: flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 3px 10px rgba(2, 132, 199, 0.55);
        transition: transform 0.15s ease;
        ${ringStyle}
      ">${station.number}</div>`
    : `<div style="
        width: 24px;
        height: 24px;
        border-radius: 9999px;
        background-color: ${isSelected ? '#7e22ce' : '#ffffff'};
        border: 3.5px solid ${isSelected ? '#ffffff' : '#7e22ce'};
        color: ${isSelected ? '#ffffff' : '#1e293b'};
        font-weight: 800;
        font-size: 10px;
        display: flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 2px 8px rgba(15, 23, 42, 0.35);
        transition: transform 0.15s ease;
        ${ringStyle}
      ">${station.number}</div>`;

  return L.divIcon({
    html: badgeHtml,
    className: 'rileslive-station-marker',
    iconSize: isUnderground ? [28, 28] : [24, 24],
    iconAnchor: isUnderground ? [14, 14] : [12, 12],
    popupAnchor: [0, -14],
  });
}

function createTrainIcon(train: ConfirmedTrain): L.DivIcon {
  const isEastbound = train.direction === 'EASTBOUND';
  const arrow = isEastbound ? '→' : '←';
  const shortDir = isEastbound ? 'Antipolo' : 'Recto';

  let bgColor = '#7e22ce'; // MOVING: LRT-2 Purple
  let borderColor = '#ffffff';
  let statusDot = '#4ade80';
  let statusTag = `${Math.round(train.speedKmh)} km/h`;

  if (train.status === 'STOPPED_AT_STATION') {
    bgColor = '#d97706'; // Amber for station dwell
    statusDot = '#fef08a';
    statusTag = '0 km/h • Stop';
  } else if (train.status === 'IN_TUNNEL') {
    bgColor = '#0284c7'; // Sky-blue for Katipunan underground tunnel
    borderColor = '#e0f2fe';
    statusDot = '#7dd3fc';
    statusTag = 'In Tunnel';
  }

  const occupantLabel = train.driverId
    ? train.passengerIds.length > 0
      ? `Driver + ${train.passengerIds.length}`
      : 'Driver Anchor'
    : `${train.passengerIds.length} pax`;

  const html = `
    <div style="
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background-color: ${bgColor};
      color: #ffffff;
      border: 2.5px solid ${borderColor};
      border-radius: 9999px;
      padding: 4px 10px;
      font-size: 11px;
      font-weight: 800;
      white-space: nowrap;
      box-shadow: 0 6px 16px rgba(15, 23, 42, 0.38);
      transform: translate(-50%, -50%);
    ">
      <span style="
        width: 8px;
        height: 8px;
        border-radius: 9999px;
        background-color: ${statusDot};
        display: inline-block;
      "></span>
      <span>🚆 ${arrow} ${shortDir}</span>
      <span style="
        background: rgba(0, 0, 0, 0.25);
        padding: 1px 6px;
        border-radius: 9999px;
        font-size: 10px;
        font-weight: 700;
      ">${statusTag} • ${occupantLabel}</span>
    </div>
  `;

  return L.divIcon({
    html,
    className: 'rileslive-train-marker',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
    popupAnchor: [0, -18],
  });
}

function createLastSeenPortalIcon(): L.DivIcon {
  const html = `
    <div style="
      width: 16px;
      height: 16px;
      border-radius: 9999px;
      background-color: #0284c7;
      border: 3px solid #ffffff;
      box-shadow: 0 0 0 4px rgba(2, 132, 199, 0.3);
      transform: translate(-50%, -50%);
    "></div>
  `;

  return L.divIcon({
    html,
    className: 'rileslive-last-seen-marker',
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function TrackCorridorLayers() {
  const [zoom, setZoom] = useState<number>(13);

  const map = useMapEvents({
    zoomend: () => {
      setZoom(map.getZoom());
    },
  });

  useEffect(() => {
    setZoom(map.getZoom());
  }, [map]);

  return (
    <>
      {/* Translucent ~40m Track Geofence Corridor */}
      <Polyline
        positions={LRT2_TRACK_PATH}
        pathOptions={{
          color: '#a855f7',
          weight: getBufferPixelWeight(zoom),
          opacity: 0.25,
          lineCap: 'round',
          lineJoin: 'round',
        }}
      />

      {/* Crisp White Outer Casing (Google Maps Transit Line Style) */}
      <Polyline
        positions={LRT2_TRACK_PATH}
        pathOptions={{
          color: '#ffffff',
          weight: 8,
          opacity: 0.95,
          lineCap: 'round',
          lineJoin: 'round',
        }}
      />

      {/* Core LRT-2 Purple Rail Line */}
      <Polyline
        positions={LRT2_TRACK_PATH}
        pathOptions={{
          color: '#7e22ce',
          weight: 5,
          opacity: 1,
          lineCap: 'round',
          lineJoin: 'round',
        }}
      />
    </>
  );
}

function MapFlyToSelected({
  selectedStation,
}: {
  selectedStation: LRT2Station | null;
}) {
  const map = useMap();

  useEffect(() => {
    if (selectedStation) {
      map.flyTo(selectedStation.coords, Math.max(map.getZoom(), 14), {
        duration: 0.6,
      });
    }
  }, [selectedStation, map]);

  return null;
}

function RecenterControl({
  onClearSelection,
}: {
  onClearSelection: () => void;
}) {
  const map = useMap();

  return (
    <button
      onClick={() => {
        onClearSelection();
        map.flyTo(LRT2_MAP_CENTER, 13, { duration: 0.8 });
      }}
      title="Recenter on LRT-2 Line"
      aria-label="Recenter on LRT-2 Line"
      className="absolute bottom-24 right-2.5 z-[1000] flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white/95 text-slate-700 shadow-lg backdrop-blur-md transition hover:bg-white hover:text-purple-700 active:scale-95"
    >
      <svg
        xmlns="http://w3.org"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-4 w-4"
      >
        <circle cx="12" cy="12" r="3" />
        <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
      </svg>
    </button>
  );
}

const KEY_LABELED_STATIONS = new Set([
  'recto',
  'araneta-center-cubao',
  'katipunan',
  'antipolo',
]);

export default function LRT2Map({
  trains,
  selectedStation,
  onSelectStation,
}: LRT2MapProps) {
  // Free, watermark-free OpenStreetMap raster tiles (no API key required)
  const osmHost = ['https://{s}.tile', 'openstreetmap.org'].join('.');
  const osmTileUrl = `${osmHost}/{z}/{x}/{y}.png`;

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-slate-100">
      <MapContainer
        center={LRT2_MAP_CENTER}
        zoom={13}
        minZoom={11}
        maxZoom={18}
        zoomControl={false}
        className="h-full w-full z-0"
      >
        <TileLayer
          attribution='&copy; <a href="https://openstreetmap.org">OpenStreetMap</a> contributors'
          url={osmTileUrl}
          subdomains={['a', 'b', 'c']}
          maxZoom={19}
        />

        <ZoomControl position="bottomright" />
        <MapFlyToSelected selectedStation={selectedStation} />
        <RecenterControl onClearSelection={() => onSelectStation(null)} />

        {/* Track Polyline + White Casing + ~40m Geofence Corridor */}
        <TrackCorridorLayers />

        {/* All 13 LRT-2 Station Markers */}
        {LRT2_STATIONS.map((station) => {
          const isSelected = selectedStation?.id === station.id;

          return (
            <Marker
              key={station.id}
              position={station.coords}
              icon={createStationIcon(station, isSelected)}
              eventHandlers={{
                click: () => onSelectStation(station),
              }}
            >
              {KEY_LABELED_STATIONS.has(station.id) && (
                <Tooltip
                  permanent
                  direction="top"
                  offset={[0, -15]}
                  className="!rounded-full !border !border-slate-200 !bg-white/95 !px-2.5 !py-0.5 !text-[11px] !font-bold !text-slate-900 !shadow-md !backdrop-blur-md"
                >
                  {station.name}
                  {station.isUnderground ? ' (Underground)' : ''}
                </Tooltip>
              )}
            </Marker>
          );
        })}

        {/* Live ConfirmedTrain Markers + Katipunan Tunnel Dashed Prediction Paths */}
        {trains.map((train) => {
          const directionLabel =
            train.direction === 'EASTBOUND'
              ? 'Eastbound → Antipolo'
              : 'Westbound → Recto';

          const statusBadgeText =
            train.status === 'MOVING'
              ? 'MOVING'
              : train.status === 'STOPPED_AT_STATION'
                ? `STOPPED AT STATION${
                    train.stoppedAtStationName
                      ? ` (${train.stoppedAtStationName})`
                      : ''
                  }`
                : 'LAST SEEN / IN TUNNEL';

          return (
            <React.Fragment key={train.id}>
              {train.status === 'IN_TUNNEL' && train.tunnelPrediction && (
                <>
                  <Polyline
                    positions={train.tunnelPrediction.dottedPath}
                    pathOptions={{
                      color: '#0284c7',
                      weight: 5,
                      opacity: 0.9,
                      dashArray: '8, 10',
                      lineCap: 'round',
                    }}
                  />
                  <Marker
                    position={train.tunnelPrediction.lastSeenCoords}
                    icon={createLastSeenPortalIcon()}
                  >
                    <Tooltip
                      permanent
                      direction="bottom"
                      offset={[0, 10]}
                      className="!rounded-full !border !border-sky-200 !bg-sky-50/95 !px-2 !py-0.5 !text-[10px] !font-bold !text-sky-800 !shadow-sm"
                    >
                      Last Seen (Tunnel Entry)
                    </Tooltip>
                  </Marker>
                </>
              )}

              <Marker
                position={[train.lat, train.lng]}
                icon={createTrainIcon(train)}
                zIndexOffset={1000}
              >
                <Popup className="rileslive-popup">
                  <div className="min-w-[230px] p-1 text-slate-900">
                    <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-1.5">
                      <span
                        className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[10px] font-extrabold tracking-wide ${
                          train.status === 'MOVING'
                            ? 'bg-purple-100 text-purple-800'
                            : train.status === 'STOPPED_AT_STATION'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-sky-100 text-sky-800'
                        }`}
                      >
                        {statusBadgeText}
                      </span>
                    </div>

                    <h3 className="mt-2 text-sm font-extrabold text-slate-900">
                      {directionLabel}
                    </h3>

                    <div className="mt-2 space-y-1 text-xs text-slate-600">
                      <div className="flex justify-between">
                        <span>Speed:</span>
                        <span className="font-bold text-slate-900">
                          {train.speedKmh} km/h
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>Confirmed Cluster:</span>
                        <span className="font-bold text-slate-900">
                          {train.passengerIds.length} passenger
                          {train.passengerIds.length === 1 ? '' : 's'}
                          {train.driverId ? ' + 1 Verified Driver' : ''}
                        </span>
                      </div>
                      {train.status === 'IN_TUNNEL' &&
                        train.tunnelPrediction && (
                          <div className="mt-1.5 rounded-md border border-sky-200 bg-sky-50 p-2 text-[11px] text-sky-800">
                            Underground near Katipunan — dead-reckoning toward{' '}
                            <strong>
                              {train.tunnelPrediction.targetStationName}
                            </strong>{' '}
                            ({Math.round(train.tunnelPrediction.elapsedSeconds)}s
                            elapsed)
                          </div>
                        )}
                    </div>
                  </div>
                </Popup>
              </Marker>
            </React.Fragment>
          );
        })}
      </MapContainer>

      {/* Clean Google Maps-Style White Translucent Legend */}
      <div
        className={`pointer-events-auto absolute bottom-5 left-4 z-[1000] rounded-2xl border border-slate-200 bg-white/95 px-4 py-3 text-xs text-slate-900 shadow-lg backdrop-blur-md ${
          selectedStation ? 'hidden sm:block' : 'block'
        }`}
      >
        <div className="mb-2 font-bold text-slate-900">LRT-2 Live Legend</div>
        <div className="mb-1.5 flex items-center gap-2.5 text-slate-700">
          <span className="inline-block h-2.5 w-5 rounded-full bg-purple-700 ring-4 ring-purple-500/20" />
          <span>Track &amp; ~40m Geofence</span>
        </div>
        <div className="mb-1.5 flex items-center gap-2.5 text-slate-700">
          <span className="inline-block h-3.5 w-3.5 rounded-full border-[3px] border-purple-700 bg-white shadow-xs" />
          <span>Elevated Station (Tap for ETA)</span>
        </div>
        <div className="mb-1.5 flex items-center gap-2.5 text-slate-700">
          <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-white bg-sky-600 shadow-xs" />
          <span>Katipunan (Underground)</span>
        </div>
        <div className="flex items-center gap-2.5 text-slate-700">
          <span className="inline-block h-0.5 w-5 border-t-2 border-dashed border-sky-600" />
          <span>Tunnel Dead-Reckoning Path</span>
        </div>
      </div>
    </div>
  );
}
