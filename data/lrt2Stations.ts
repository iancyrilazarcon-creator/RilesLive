export interface LRT2Station {
  id: string;
  number: number;
  name: string;
  coords: [number, number]; // [latitude, longitude]
  isUnderground: boolean;
  municipality: string;
}

export const LRT2_STATIONS: LRT2Station[] = [
  {
    id: 'recto',
    number: 1,
    name: 'Recto',
    coords: [14.6035, 120.9835],
    isUnderground: false,
    municipality: 'Manila',
  },
  {
    id: 'legarda',
    number: 2,
    name: 'Legarda',
    coords: [14.6009, 120.9926],
    isUnderground: false,
    municipality: 'Manila',
  },
  {
    id: 'pureza',
    number: 3,
    name: 'Pureza',
    coords: [14.6018, 121.0052],
    isUnderground: false,
    municipality: 'Manila',
  },
  {
    id: 'v-mapa',
    number: 4,
    name: 'V. Mapa',
    coords: [14.6041, 121.0172],
    isUnderground: false,
    municipality: 'Manila',
  },
  {
    id: 'j-ruiz',
    number: 5,
    name: 'J. Ruiz',
    coords: [14.6106, 121.0262],
    isUnderground: false,
    municipality: 'San Juan',
  },
  {
    id: 'gilmore',
    number: 6,
    name: 'Gilmore',
    coords: [14.6135, 121.0342],
    isUnderground: false,
    municipality: 'Quezon City',
  },
  {
    id: 'betty-go-belmonte',
    number: 7,
    name: 'Betty Go-Belmonte',
    coords: [14.6186, 121.0428],
    isUnderground: false,
    municipality: 'Quezon City',
  },
  {
    id: 'araneta-center-cubao',
    number: 8,
    name: 'Araneta Center-Cubao',
    coords: [14.6227, 121.0528],
    isUnderground: false,
    municipality: 'Quezon City',
  },
  {
    id: 'anonas',
    number: 9,
    name: 'Anonas',
    coords: [14.6279, 121.0647],
    isUnderground: false,
    municipality: 'Quezon City',
  },
  {
    id: 'katipunan',
    number: 10,
    name: 'Katipunan',
    coords: [14.6309, 121.0726],
    isUnderground: true,
    municipality: 'Quezon City',
  },
  {
    id: 'santolan',
    number: 11,
    name: 'Santolan',
    coords: [14.6224, 121.0859],
    isUnderground: false,
    municipality: 'Pasig / Marikina',
  },
  {
    id: 'marikina-pasig',
    number: 12,
    name: 'Marikina-Pasig',
    coords: [14.6204, 121.1003],
    isUnderground: false,
    municipality: 'Marikina / Cainta',
  },
  {
    id: 'antipolo',
    number: 13,
    name: 'Antipolo',
    coords: [14.6248, 121.1213],
    isUnderground: false,
    municipality: 'Antipolo, Rizal',
  },
];

export const LRT2_TRACK_PATH: [number, number][] = LRT2_STATIONS.map(
  (station) => station.coords
);

export const LRT2_MAP_CENTER: [number, number] = [14.6185, 121.0525];
