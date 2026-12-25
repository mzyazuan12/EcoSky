import { useSyncExternalStore } from "react";
import { ask, type Airport, type Flights, type Sky, type Warning } from "./api";

/** The live feeds, fetched once for the whole site and shared by the globe and the page. */
export type Live = { flights: Flights | null; sky: Sky | null; warnings: Warning[] | null; airports: Airport[]; types: { code: string; name: string }[]; error: string | null; openedAt: number };
let state: Live = { flights: null, sky: null, warnings: null, airports: [], types: [], error: null, openedAt: 0 };
const EMPTY = state, listeners = new Set<() => void>();
const put = (next: Partial<Live>) => { state = { ...state, ...next }; listeners.forEach((f) => f()); };
export const current = () => state;
export const listen = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const useLive = () => useSyncExternalStore(listen, current, () => EMPTY);

let started = false;
export function start() {
  if (started) return;
  started = true; put({ openedAt: Date.now() });
  // Ask again when the next report is due. After a failure, wait longer each time.
  const keep = (load: () => Promise<number>, failed: (e: Error) => void) => {
    let misses = 0;
    const run = async () => {
      let wait: number;
      if (document.hidden) { document.addEventListener("visibilitychange", run, { once: true }); return; }
      try { wait = await load(); misses = 0; } catch (e) { failed(e as Error); wait = Math.min(60, 4 * 2 ** misses++); }
      setTimeout(run, wait * 1000);
    };
    void run();
  };
  keep(async () => { const f = await ask<Flights>("flights"); if (f.at !== state.flights?.at || f.whole !== state.flights.whole) put({ flights: f, error: null }); else put({ error: null }); return f.whole ? Math.max(30, f.at + f.every_s + 5 - Date.now() / 1000) : 10; }, (e) => put({ error: e.message }));
  keep(async () => { put({ sky: await ask<Sky>("sky") }); return 1800; }, () => {});
  keep(async () => { put({ warnings: await ask<Warning[]>("warnings") }); return 600; }, () => {});
  keep(async () => { const [airports, types] = await Promise.all([ask<Airport[]>("airports"), ask<Live["types"]>("aircraft")]); put({ airports, types }); return 86400; }, () => {});
}
