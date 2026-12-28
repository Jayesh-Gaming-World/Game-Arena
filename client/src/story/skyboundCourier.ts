// Skybound Courier: deterministic sector flight. Every action crosses exactly one sector.
// The navigator sees the corridor and the vertical wind before committing.
export const MIN_ALTITUDE = 1;
export const MAX_ALTITUDE = 7;
export const MAX_CHARGE = 10;

export type FlightAction = "glide" | "climb" | "dive" | "boost";
export const FLIGHT_ACTIONS = ["glide", "climb", "dive", "boost"] as const;
export const MANEUVERS: Record<FlightAction, { label: string; lift: number; charge: number }> = {
  glide: { label: "Glide", lift: 0, charge: 0 },
  climb: { label: "Climb", lift: 1, charge: -2 },
  dive: { label: "Dive", lift: -1, charge: 1 },
  boost: { label: "Boost", lift: 2, charge: -3 },
};

type Wind = -1 | 0 | 1;
export type Sector = Readonly<{ name: string; floor: number; ceiling: number; wind: Wind }>;
export type FlightLevel = Readonly<{ altitude: number; charge: number; sectors: readonly Sector[] }>;

function sector(name: string, floor: number, ceiling: number, wind: Wind = 0): Sector {
  return { name, floor, ceiling, wind };
}

// Authored flight corridors, not random tracks. Later deliveries use stronger winds,
// narrower corridors and tighter battery reserves. A dive recovers a unit of charge.
export const SKYBOUND_LEVELS: readonly FlightLevel[] = [
  { altitude: 3, charge: 6, sectors: [
    sector("Harbor mouth", 2, 4), sector("Copper cranes", 4, 5),
    sector("Lower viaduct", 3, 4), sector("Beacon dock", 2, 3),
  ] },
  { altitude: 3, charge: 6, sectors: [
    sector("Ridge approach", 3, 4, 1), sector("Thermal lift", 5, 6, 1),
    sector("Stone arch", 3, 4, -1), sector("Crosswind pass", 4, 5, -1),
    sector("Valley floor", 3, 4), sector("Weather station", 2, 3),
  ] },
  { altitude: 4, charge: 5, sectors: [
    sector("Ice shelves", 4, 5), sector("Radio mast", 5, 6),
    sector("Snow squall", 4, 5, -1), sector("Wind gap", 5, 6, -1),
    sector("Ice cavern", 4, 5), sector("Blue spire", 5, 6, 1),
    sector("Frozen lake", 3, 4, -1),
  ] },
  { altitude: 5, charge: 4, sectors: [
    sector("Silent thunder", 4, 5), sector("Storm shelf", 2, 3, -1),
    sector("Pressure front", 4, 5), sector("Turbine throat", 5, 6, -1),
    sector("Eye of the storm", 5, 6, 1), sector("Storm spillway", 3, 4, -1),
    sector("High cable", 4, 5), sector("Relay tower", 3, 4),
  ] },
  { altitude: 3, charge: 6, sectors: [
    sector("Dawn cliff", 4, 5, 1), sector("Cloud vault", 5, 6),
    sector("Narrow spur", 3, 4, -1), sector("Broken bridge", 3, 4),
    sector("Radio crown", 5, 6, 1), sector("Lightning channel", 5, 6, -1),
    sector("Floodplain", 3, 4, -1), sector("Sunrise ascent", 5, 6),
    sector("Haven gate", 4, 5, -1), sector("Hospital roof", 3, 4),
  ] },
];

export type FlightState = Readonly<{
  step: number;
  altitude: number;
  charge: number;
  status: "flying" | "landed" | "crashed";
  reason: string;
}>;

export function startFlight(level: FlightLevel): FlightState {
  return { step: 0, altitude: level.altitude, charge: level.charge, status: "flying", reason: "" };
}

export function canManeuver(state: FlightState, action: FlightAction): boolean {
  return state.status === "flying" && state.charge + MANEUVERS[action].charge >= 0;
}

export function crossSector(level: FlightLevel, state: FlightState, action: FlightAction): FlightState {
  if (!canManeuver(state, action)) return state;
  const next = level.sectors[state.step];
  if (!next) return state;
  const maneuver = MANEUVERS[action];
  const altitude = state.altitude + maneuver.lift + next.wind;
  const charge = Math.min(MAX_CHARGE, state.charge + maneuver.charge);
  if (altitude < MIN_ALTITUDE || altitude > MAX_ALTITUDE || altitude < next.floor || altitude > next.ceiling) {
    const reason = altitude < next.floor ? "Too low" : "Too high";
    return { ...state, altitude, charge, status: "crashed",
      reason: `${reason} at ${next.name}: altitude ${altitude}, safe band ${next.floor}–${next.ceiling}. Plan your descent, climb and wind together.` };
  }
  const step = state.step + 1;
  return { step, altitude, charge, status: step === level.sectors.length ? "landed" : "flying", reason: "" };
}
