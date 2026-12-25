"use client";
import { useEffect, useId, useState, type FormEvent } from "react";
import type { Airport, Plan, Way } from "@/lib/api";
import { useLive } from "@/lib/live";
import { match, usePlan } from "@/lib/plan";
import { hours, n, signed, tonnes, town } from "@/lib/words";
import type { WaySpec } from "@/world/ways";
import { Button } from "./Bits";
import { Pin } from "./Globe";

function AirportField({ label, value, onPick, list }: { label: string; value: Airport | null; onPick: (a: Airport | null) => void; list: Airport[] }) {
  const id = useId(), [text, setText] = useState<string | null>(null), [at, setAt] = useState(0);
  const found = text === null ? [] : match(list, text), name = value ? `${town(value)}, ${value.iata}` : "";
  const take = (a?: Airport) => { if (a) onPick(a); setText(null); };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} role="combobox" aria-expanded={found.length > 0} aria-controls={`${id}-list`} aria-activedescendant={found.length ? `${id}-${at}` : undefined} autoComplete="off" spellCheck={false}
        placeholder="City or code" value={text ?? name} onFocus={(e) => e.target.select()} onBlur={() => take(found[at])}
        onChange={(e) => { setText(e.target.value); setAt(0); if (!e.target.value) onPick(null); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (found.length) setAt((at + (e.key === "ArrowDown" ? 1 : found.length - 1)) % found.length); }
          else if (e.key === "Enter" && text !== null) { e.preventDefault(); take(found[at]); }
          else if (e.key === "Escape") setText(null);
        }} />
      {text !== null && text.trim() !== "" && list.length > 0 && (
        <ul id={`${id}-list`} role="listbox">
          {found.map((a, i) => <li key={a.iata} id={`${id}-${i}`} role="option" aria-selected={i === at} onPointerDown={(e) => { e.preventDefault(); take(a); }}><b>{town(a)}</b> {a.name} <i>{a.iata}</i></li>)}
          {!found.length && <li className="none">No airport by that name</li>}
        </ul>
      )}
    </div>
  );
}

/** Ask for a route between two airports and see the three ways to fly it. */
export function Planner({ first, shown, onPlan }: { first?: [string, string]; shown: boolean; onPlan: (p: Plan | null) => void }) {
  const { airports: list, types, error: down } = useLive(), { plan, busy, error, go } = usePlan();
  const [ends, setEnds] = useState<[Airport | null, Airport | null]>([null, null]), [type, setType] = useState("");
  const [asked, setAsked] = useState<[Airport, Airport] | null>(null);
  const run = (a: Airport, b: Airport, aircraft: string) => { setAsked([a, b]); void go({ origin: a.iata, destination: b.iata, ...(aircraft && { aircraft }) }); };
  const [from, to] = first ?? [];
  useEffect(() => {
    const a = list.find((x) => x.iata === from), b = list.find((x) => x.iata === to);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the airports named in the address are only known once the list has loaded
    if (a && b) { setEnds([a, b]); run(a, b, ""); }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, for the first trip
  }, [list, from, to]);
  useEffect(() => { onPlan(plan); }, [plan, onPlan]);
  const submit = (e: FormEvent) => { e.preventDefault(); if (ends[0] && ends[1]) run(ends[0], ends[1], type); };
  return (
    <div className="planner">
      <form onSubmit={submit}>
        <AirportField label="From" value={ends[0]} onPick={(a) => setEnds([a, ends[1]])} list={list} />
        <AirportField label="To" value={ends[1]} onPick={(b) => setEnds([ends[0], b])} list={list} />
        <div className="field"><label htmlFor="type">Aircraft</label>
          <select id="type" value={type} onChange={(e) => setType(e.target.value)}><option value="">Usual for the distance</option>{types.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</select></div>
        <Button type="submit" disabled={busy || !ends[0] || !ends[1]}>{busy ? "Planning" : "Plan route"}</Button>
      </form>
      <div aria-live="polite">
        {(error ?? (list.length ? null : down)) && <p className="bad">{error ?? down}</p>}
        {plan && asked && !error && <Answer plan={plan} busy={busy} />}
      </div>
      {shown && plan && asked && !busy && asked.map((a) => <Pin key={a.iata} to={{ lat: a.lat, lon: a.lon }} className="port">{town(a)}</Pin>)}
    </div>
  );
}

const NAMES = { direct: "Shortest line", agent: "The agent", optimum: "Best possible" } as const;
export function Answer({ plan, busy = false }: { plan: Plan; busy?: boolean }) {
  const { direct, agent } = plan.routes, saved = direct.fuel_kg - agent.fuel_kg, minutes = direct.minutes - agent.minutes, storms = direct.storm_km - agent.storm_km;
  const thunder = plan.weather?.filter((w) => w.thunder).length;
  const row = (k: keyof typeof NAMES, w: Way) => (
    <tr key={k} data-way={k} className={plan.chosen === k ? "pick" : ""}>
      <th scope="row">{NAMES[k]}</th><td>{tonnes(w.fuel_kg)} t</td><td>{k === "direct" ? "" : `${signed(((w.fuel_kg - direct.fuel_kg) / direct.fuel_kg) * 100)}%`}</td><td>{hours(w.minutes)}</td><td>{n(w.storm_km)} km</td><td>{n(w.contrail_km)} km</td><td>{w.traffic ? n(w.traffic.length) : "?"}</td>
    </tr>);
  return (
    <div className={`answer ${busy ? "old" : ""}`}>
      <p className="verdict">{plan.chosen === "agent"
        ? <>The agent’s route burns {n(saved)} kg less fuel than the shortest line{minutes >= 1 ? <> and lands {hours(minutes)} sooner</> : minutes <= -1 ? <>, though it takes {hours(-minutes)} longer</> : null}.{storms > 20 && <> It also stays out of {n(storms)} km of storms.</>}</>
        : <>The agent found nothing better than the shortest line today, so EcoSky says to fly that.</>}</p>
      <div className="wide"><table>
        <thead><tr><td /><th>Fuel</th><th>Change</th><th>Time</th><th>In storms</th><th>Leaving trails</th><th>Nearby aircraft</th></tr></thead>
        <tbody>{row("direct", direct)}{row("agent", agent)}{row("optimum", plan.routes.optimum)}</tbody>
      </table></div>
      <p className="small">{plan.aircraft_name}, {n(plan.km)} km, carrying {tonnes(plan.payload_kg)} t.{thunder !== undefined && <> Open-Meteo expects thunderstorm weather at {thunder} of 10 points on the way.</>}{!plan.warnings_checked && <> Storm warnings aren’t available right now, so they weren’t checked.</>}</p>
    </div>
  );
}

/** The three routes as lines for the globe. A plan holds cruising heights only, so the ends come down to the airports here. */
export const planWays = (p: Plan): WaySpec[] =>
  ([["direct", "plain"], ["optimum", "best"], ["agent", "chosen"]] as const).map(([id, look]) => ({
    id, look, path: p.routes[id].path.map(([lat, lon, feet], i, all) => [lat, lon, i === 0 || i === all.length - 1 ? 0 : feet]),
  }));
