import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ask, type Airport, type Plan } from "./api";
import { hours, n } from "./words";

/** Airports for what someone typed: the exact code first, then cities, then names. */
export function match(list: Airport[], text: string, most = 7) {
  const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const t = plain(text.trim()); if (!t) return [];
  const score = (a: Airport) => {
    const city = plain(a.city), name = plain(a.name);
    return (a.iata.toLowerCase() === t ? 100 : city.startsWith(t) ? 50 : city.includes(t) ? 20 : name.startsWith(t) ? 18 : name.includes(t) ? 10 : 0) + (a.large ? 5 : 0);
  };
  return list.map((a) => [score(a), a] as const).filter(([s]) => s > 5).sort((a, b) => b[0] - a[0] || a[1].city.length - b[1].city.length).slice(0, most).map(([, a]) => a);
}

export type Trip = { origin: string | [number, number]; destination: string | [number, number]; aircraft?: string; altitude_ft?: number };
/** Plans routes one at a time. A newer request replaces the one still running. */
export function usePlan() {
  const [state, set] = useState<{ plan: Plan | null; busy: boolean; error: string | null }>({ plan: null, busy: false, error: null });
  const running = useRef<AbortController | null>(null);
  const go = useCallback(async (trip: Trip) => {
    running.current?.abort();
    const mine = (running.current = new AbortController());
    set((s) => ({ ...s, busy: true, error: null }));
    try {
      const plan = await ask<Plan>("routes", trip, mine.signal);
      tally(plan); set({ plan, busy: false, error: null });
    } catch (e) { if (!mine.signal.aborted) set({ plan: null, busy: false, error: (e as Error).message }); }
  }, []);
  useEffect(() => () => running.current?.abort(), []);
  return { ...state, go };
}

/** What to make of a plan. The agent weighs storms as well as fuel, so its best route can burn more. */
export function verdict({ chosen, routes: { direct, agent } }: Plan) {
  if (chosen !== "agent") return "The agent found nothing better than the shortest line today, so EcoSky says to fly that.";
  const saved = direct.fuel_kg - agent.fuel_kg, sooner = Math.round(direct.minutes) - Math.round(agent.minutes), storms = `stay${saved < 0 ? "" : "s"} out of ${n(direct.storm_km - agent.storm_km)} km of storms.`;
  const burns = `The agent’s route burns ${n(Math.abs(saved))} kg ${saved < 0 ? "more" : "less"} fuel than the shortest line`;
  if (saved < 0) return `${burns}${sooner >= 1 ? ` and lands ${hours(sooner)} sooner` : sooner <= -1 ? ` and takes ${hours(-sooner)} longer` : ""}, to ${storms}`;
  return `${burns}${sooner >= 1 ? ` and lands ${hours(sooner)} sooner` : sooner <= -1 ? `, though it takes ${hours(-sooner)} longer` : ""}.${direct.storm_km - agent.storm_km > 20 ? ` It also ${storms}` : ""}`;
}

/** What the visitor's own routes would have saved so far. */
let sum = { routes: 0, fuel_kg: 0, co2_kg: 0 };
const NONE = sum, ears = new Set<() => void>();
function tally({ chosen, routes }: Plan) {
  const { direct } = routes, pick = routes[chosen];
  sum = { routes: sum.routes + 1, fuel_kg: sum.fuel_kg + direct.fuel_kg - pick.fuel_kg, co2_kg: sum.co2_kg + direct.co2_kg - pick.co2_kg };
  ears.forEach((f) => f());
}
export const useTally = () => useSyncExternalStore((f) => { ears.add(f); return () => { ears.delete(f); }; }, () => sum, () => NONE);
