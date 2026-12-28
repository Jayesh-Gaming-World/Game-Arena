/**
 * Scenic environments are presentation only. The shared road geometry, lane
 * widths, traffic, race clock and scoring never depend on this catalog.
 */
export type TurboTrackId = "coast" | "alpine" | "desert" | "neon";
export type TurboTrack = Readonly<{
  id: TurboTrackId;
  name: string;
  description: string;
  color: string;
}>;

export const DEFAULT_TURBO_TRACK: TurboTrackId = "coast";

export const TURBO_TRACKS: readonly TurboTrack[] = [
  { id: "coast", name: "Sunset Coast", description: "Ocean cliffs and a golden sunset", color: "#ff9959" },
  { id: "alpine", name: "Alpine Pass", description: "Snowy peaks and pine-lined roads", color: "#bceaff" },
  { id: "desert", name: "Desert Canyon", description: "Red rock formations and sunlit dunes", color: "#e9aa62" },
  { id: "neon", name: "Neon City", description: "A night skyline and luminous signs", color: "#dc80ff" },
];

export function turboTrackById(id: TurboTrackId): TurboTrack {
  return TURBO_TRACKS.find(track => track.id === id) ?? TURBO_TRACKS[0];
}

/** Both seats use the same room-derived visual theme, independent of seat and
 * traffic RNG. No new network state and no client-selected online advantage.
 */
export function onlineTurboTrack(room: string): TurboTrackId {
  let hash = 2166136261;
  for (let i = 0; i < room.length; i++) {
    hash = Math.imul(hash ^ room.charCodeAt(i), 16777619);
  }
  return TURBO_TRACKS[(hash >>> 0) % TURBO_TRACKS.length].id;
}
