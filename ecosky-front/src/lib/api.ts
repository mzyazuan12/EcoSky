export type Flights = {
  at: number; every_s: number; whole: boolean;
  hex: string[]; callsign: string[]; country: string[]; type: string[]; reg: string[]; squawk: string[];
  lat: number[]; lon: number[]; alt_ft: number[]; speed_kt: number[]; track: number[]; climb_fpm: number[]; fuel_kg_h: (number | null)[];
  contrail: number[]; danger: number[];
  summary: {
    airborne: number; on_ground: number; modelled: number; fuel_kg_s: number; co2_t_h: number; contrails: number; in_danger: number; km_per_s: number;
    by_type: [string, number][]; by_country: [string, number][]; by_height: [string, number][];
    emergencies: { hex: string; callsign: string; what: string }[];
  };
};
export type Sky = {
  rows: number; columns: number; run: number; u: number[]; v: number[]; contrail: number[];
  storms: [number, number, number][]; peak: { kt: number; lat: number; lon: number };
};
export type Warning = { hazard: string; where: string; detail: string; base_ft: number; top_ft: number; until: number; area: [number, number][] };
export type Place = { iata: string; name: string; city: string; lat: number; lon: number };
export type Airport = Place & { country: string; large: boolean };
export type Flight = {
  hex: string; callsign: string; type: string; type_name: string | null; reg: string; operator: string | null; country: string | null;
  lat: number; lon: number; at: number; alt_ft: number; speed_kt: number; track: number; climb_fpm: number; squawk: string;
  mach: number | null; selected_alt_ft: number | null; source: "transponder" | "snapshot"; emergency: string | null;
  wind_kt: number | null; wind_from: number | null; temp_c: number | null; fuel_kg_h: number | null; co2_kg_h: number | null; contrail: boolean | null;
  warnings: { hazard: string; where: string; detail: string; top_ft: number }[];
  took_off_from: Place | null;
  route: { origin: Place; destination: Place; airline: string | null; km: number; done: number; left_km: number; left_min: number | null } | null;
  flown: [number, number, number][]; burnt_kg: number | null;
};
export type Way = {
  fuel_kg: number; co2_kg: number; minutes: number; km: number; storm_km: number; contrail_km: number;
  path: [number, number, number][]; wind_kt: number[]; levels: number[]; traffic: string[] | null;
};
export type Plan = {
  aircraft: string; aircraft_name: string; km: number; in_air: boolean; chosen: "agent" | "direct"; payload_kg: number; warnings_checked: boolean; forecast_run: number;
  routes: { direct: Way; agent: Way; optimum: Way };
  weather: { lat: number; lon: number; at: number; cape: number; code: number; thunder: boolean }[] | null;
};
export type Near = { hex: string; callsign: string; type: string; reg: string; lat: number; lon: number; alt_ft: number; speed_kt: number; track: number; climb_fpm: number; at: number };

export async function ask<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const wait = AbortSignal.timeout(60000);
  let r: Response;
  try {
    r = await fetch(`/api/${path}`, {
      signal: signal ? AbortSignal.any([signal, wait]) : wait,
      ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error("EcoSky’s server can’t be reached. Check your connection and try again.");
  }
  const answer = await r.json().catch(() => null);
  if (!r.ok || answer === null) throw new Error(answer?.error ?? "EcoSky’s server isn’t answering. If you’re running it yourself, start the API first.");
  return answer as T;
}
type Flown<K extends string> = Record<K, number>;
type Totals = { flights: number; fuel_saved: Flown<"agent" | "ecosky" | "best">; agent_won: number; storm_km: Flown<"direct" | "agent" | "ecosky" | "best">; minutes: Flown<"direct" | "agent" | "ecosky" | "best"> };
export type Measured = {
  days: number; all: Totals; share_of_possible: number; bands: (Totals & { from_km: number; to_km: number })[];
  flights: { from: string; to: string; aircraft: string; km: number; day: number; agent: number; best: number }[];
};
