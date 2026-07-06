export type Region = "greenland" | "antarctica";
export type CustomPin = { lat: number; lon: number; name: string };

export interface AppState {
  region: Region;
  month: number;               // 0..11
  levelIdx: number;            // index into the region's altitude preset list
  station: number;             // index into baseStations + custom pins
  custom: Record<Region, CustomPin[]>;
  yearRange: [number, number]; // inclusive; from manifest years
}

export const initialState = (years: [number, number]): AppState => ({
  region: "greenland",
  month: 2,
  levelIdx: 13, // 16 km preset (closest to the design's 15 km default)
  station: 4,
  custom: { greenland: [], antarctica: [] },
  yearRange: years,
});
