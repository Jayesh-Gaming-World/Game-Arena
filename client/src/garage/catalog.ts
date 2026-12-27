/**
 * Turbo Rush cars bought with AC. The server (backend/app/garage.py) owns the prices and who owns
 * what; this copy is for display and is checked against it in tests.
 */
export type CarId = "coaster" | "dune_gt" | "midnight_rs" | "solar_one";

export type Car = {
  id: CarId;
  name: string;
  cost: number;
  /** What a Solo run's score is multiplied by. Online races ignore it. */
  multiplier: number;
  /** Body colour, or null for the colour the model comes with. */
  paint: string | null;
  swatch: string;
};

export const STARTER: CarId = "coaster";

export const CARS: Car[] = [
  { id: "coaster", name: "Coaster", cost: 0, multiplier: 1, paint: null, swatch: "#d8231c" },
  { id: "dune_gt", name: "Dune GT", cost: 75, multiplier: 1.1, paint: "#ffb000", swatch: "#ffb000" },
  { id: "midnight_rs", name: "Midnight RS", cost: 200, multiplier: 1.25, paint: "#5a22d6", swatch: "#7a48f0" },
  { id: "solar_one", name: "Solar One", cost: 500, multiplier: 1.5, paint: "#12c27e", swatch: "#12c27e" },
];

export type GarageState = { balance: number; equipped: CarId; owned: CarId[]; cars: Car[] };

export function newGarage(): GarageState {
  return { balance: 0, equipped: STARTER, owned: [STARTER], cars: CARS };
}

/** Reads a server reply. Cars this version does not know are left out, and live prices replace the copies here. */
export function readGarage(reply: unknown): GarageState | null {
  const data = reply as { balance?: unknown; equipped?: unknown; owned?: unknown; cars?: unknown } | null;
  if (!data || typeof data.balance !== "number" || !Array.isArray(data.owned) || !Array.isArray(data.cars)) return null;
  const live = new Map((data.cars as { id: string; cost: number; multiplier: number }[]).map(car => [car.id, car]));
  const cars = CARS.filter(car => live.has(car.id)).map(car => ({ ...car, cost: live.get(car.id)!.cost, multiplier: live.get(car.id)!.multiplier }));
  const owned = cars.map(car => car.id).filter(id => id === STARTER || (data.owned as string[]).includes(id));
  return { balance: data.balance, equipped: owned.find(id => id === data.equipped) ?? STARTER, owned, cars };
}

export function carById(garage: GarageState, id: CarId): Car {
  return garage.cars.find(car => car.id === id) ?? CARS[0];
}

export type CarAction = { label: string; disabled: boolean };

/** What a car's button says and whether it can be pressed. Buying takes a second tap. */
export function carAction(garage: GarageState, balance: number, car: Car, asked: boolean, busy: CarId | null): CarAction {
  if (busy === car.id) return { label: "One moment…", disabled: true };
  if (garage.equipped === car.id) return { label: "Driving", disabled: true };
  if (garage.owned.includes(car.id)) return { label: "Drive", disabled: busy !== null };
  if (balance < car.cost) return { label: `Need ${car.cost - balance} more AC`, disabled: true };
  return { label: asked ? `Confirm ${car.cost} AC` : `Buy · ${car.cost} AC`, disabled: busy !== null };
}
