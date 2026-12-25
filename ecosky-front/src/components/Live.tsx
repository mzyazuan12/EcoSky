"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ask, type Flight, type Flights, type Near, type Plan } from "@/lib/api";
import { frameTrip, narrow } from "@/lib/frame";
import { useLive } from "@/lib/live";
import { clamp, km } from "@/lib/math";
import { usePlan, useTally } from "@/lib/plan";
import { ago, compass, hazard, hours, kmh, n, place, tonnes, town } from "@/lib/words";
import type { World } from "@/world";
import { Button } from "./Bits";
import { Pin, useWorld } from "./Globe";
import { Answer, Planner, planWays } from "./Planner";
import { flightWays } from "./Story";

const LAYERS = [["wind", "Wind"], ["storm", "Storms"], ["trail", "Trail-forming air"], ["warn", "Warnings"]] as const;
type Layer = (typeof LAYERS)[number][0];
type Filter = { text: string; only: "all" | "contrail" | "danger" | "emergency" };

/** Which aircraft a filter keeps, or null for all of them. */
export function sift(f: Flights, { text, only }: Filter): number[] | null {
  const t = text.trim().toLowerCase();
  if (!t && only === "all") return null;
  const pool = only === "contrail" ? f.contrail : only === "danger" ? f.danger : only === "emergency" ? f.summary.emergencies.map((e) => f.hex.indexOf(e.hex)).filter((i) => i >= 0) : f.hex.map((_, i) => i);
  if (!t) return pool;
  const has = (i: number) => f.callsign[i].toLowerCase().startsWith(t) || f.reg[i].toLowerCase().startsWith(t) || f.hex[i] === t || f.type[i].toLowerCase() === t || f.country[i].toLowerCase().startsWith(t);
  return pool.filter(has);
}

export function Live() {
  const world = useWorld();
  // The address says what to open with, so wait until there is a page to read it from.
  return world === undefined ? <main id="main" /> : <Tracker world={world} />;
}

function Tracker({ world }: { world: World | null }) {
  const { flights, error } = useLive(), asked = useState(() => new URLSearchParams(location.search))[0];
  const [tab, setTab] = useState<"sky" | "plan">(asked.has("plan") || asked.has("from") ? "plan" : "sky"), [open, setOpen] = useState(!narrow());
  const [hex, setHex] = useState<string | null>(asked.get("flight")), [plan, setPlan] = useState<Plan | null>(null);
  const [filter, setFilter] = useState<Filter>({ text: "", only: "all" }), [on, setOn] = useState<Set<Layer>>(new Set()), [now, setNow] = useState(() => Date.now()), [hover, setHover] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ hex: string; flight: Flight | null; error: string | null } | null>(null);
  const kept = useMemo(() => (flights && tab === "sky" ? sift(flights, filter) : null), [flights, filter, tab]);
  const mine = detail?.hex === hex ? detail : null, flight = mine?.flight ?? null;
  const pick = useCallback((h: string | null) => { setHex(h); if (h) setOpen(true); }, []);
  const onPlan = useCallback((p: Plan | null) => setPlan(p), []);

  useEffect(() => { const t = setInterval(() => { setNow(Date.now()); setHover(world?.hover ?? null); }, 250); return () => clearInterval(t); }, [world]);

  // Take the globe over from the story, and hand it back on the way out.
  useEffect(() => {
    if (!world) return;
    const stop = world.handOver(pick); document.documentElement.classList.add("free");
    world.aimAt({ lat: clamp(world.aim.lat, -60, 60), dist: 1.6, tilt: 0, x: narrow() ? 0 : 0.2, y: 0 });
    return () => { stop(); document.documentElement.classList.remove("free"); };
  }, [world, pick]);
  useEffect(() => { world?.show(Object.fromEntries([...on].map((k) => [k, 1]))); }, [world, on]);
  useEffect(() => { if (!world || !flights) return; const set = kept && new Set(kept); world.planes.only(set && ((i) => set.has(i))); }, [world, flights, kept]);

  // The chosen flight: its details now and every 15 seconds.
  useEffect(() => {
    const u = new URL(location.href); u.search = hex ? `?flight=${hex}` : ""; history.replaceState(history.state, "", u);
    if (!hex) return;
    const stop = new AbortController();
    const load = async () => {
      if (!document.hidden) try { const f = await ask<Flight>(`flights/${hex}`, undefined, stop.signal); setDetail({ hex, flight: f, error: null }); world?.planes.refresh([f]); }
      catch (e) { if (!stop.signal.aborted) setDetail((d) => ({ hex, flight: d?.hex === hex ? d.flight : null, error: (e as Error).message })); }
      if (!stop.signal.aborted) timer = setTimeout(load, 15000);
    };
    let timer: ReturnType<typeof setTimeout>; void load();
    world?.chase(hex);
    return () => { stop.abort(); clearTimeout(timer); world?.letGo(); };
  }, [hex, world]);

  // Zoomed in close, ask for fresher positions of what is in view.
  useEffect(() => {
    if (!world) return;
    const stop = new AbortController();
    const t = setInterval(async () => {
      const { lat, lon, dist } = world.pose; if (dist > 0.45 || document.hidden) return;
      try { world.planes.refresh(await ask<Near[]>(`nearby?lat=${lat.toFixed(2)}&lon=${(((lon + 540) % 360) - 180).toFixed(2)}&nm=${Math.round(Math.min(250, Math.max(40, dist * 1400)))}`, undefined, stop.signal)); } catch { /* the whole-sky report still moves them */ }
    }, 10000);
    return () => { stop.abort(); clearInterval(t); };
  }, [world]);

  // Lines on the globe: the route being planned, or the chosen flight's track.
  const showPlan = tab === "plan" && !hex && plan;
  useEffect(() => { world?.ways.set(showPlan ? planWays(showPlan) : flight ? flightWays(flight) : [], world.now()); }, [world, showPlan, flight]);
  useEffect(() => {
    if (!world || !showPlan) return;
    const w = showPlan.routes.direct.path, a = w[0], b = w[w.length - 1];
    world.aimAt(frameTrip([a[0], a[1]], [b[0], b[1]], narrow()));
  }, [world, showPlan]);

  const at = hover && flights ? flights.hex.indexOf(hover) : -1;
  return (
    <main id="main" className={`live ${open ? "open" : ""}`}>
      <h1 className="sr">Live map of every aircraft in the air</h1>
      <aside className="panel" aria-label="Flights and routes">
        <button type="button" className="grip" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show the map" : flights ? `${n(flights.summary.airborne)} aircraft. Search, filter or plan` : "Search, filter or plan"}</button>
        <div className="inner">
          {hex && <Card key={hex} hex={hex} flight={flight} error={mine?.error ?? null} now={now} onClose={() => pick(null)} />}
          <div hidden={!!hex}>
            <div className="tabs" role="tablist">
              <button type="button" role="tab" aria-selected={tab === "sky"} onClick={() => setTab("sky")}>In the air</button>
              <button type="button" role="tab" aria-selected={tab === "plan"} onClick={() => setTab("plan")}>Plan a route</button>
            </div>
            <div hidden={tab !== "plan"}><Planner first={asked.get("from") && asked.get("to") ? [asked.get("from")!.toUpperCase(), asked.get("to")!.toUpperCase()] : undefined} shown={tab === "plan" && !hex} onPlan={onPlan} /><Tally /></div>
            {tab === "sky" && (flights ? <Sky f={flights} kept={kept} filter={filter} setFilter={setFilter} pick={pick} now={now} /> : <p className="lede">{error ?? "Asking OpenSky who is in the air."}</p>)}
          </div>
        </div>
      </aside>
      <div className="keys">
        {error && flights && <p className="bad">No new report. {error}</p>}
        <div className="layers" role="group" aria-label="Show on the globe">{LAYERS.map(([k, name]) => <Button key={k} aria-pressed={on.has(k)} data-layer={k} onClick={() => setOn((s) => { const t = new Set(s); if (!t.delete(k)) t.add(k); return t; })}>{name}</Button>)}</div>
        <p className="scale"><span>Little fuel</span><i /><span>13 t an hour</span></p>
        <div className="zoom"><Button aria-label="Zoom in" onClick={() => world?.zoom(0.6)}>+</Button><Button aria-label="Zoom out" onClick={() => world?.zoom(1.6)}>−</Button></div>
      </div>
      {world === null && <p className="lede nomap">This browser can’t draw the globe. Search, flight details and route planning still work.</p>}
      {at >= 0 && hover !== hex && <Pin to={{ lat: 0, lon: 0, hex: hover! }}>{flights!.callsign[at] || flights!.reg[at] || hover} {flights!.type[at]}</Pin>}
      {hex && flight && <Pin to={{ lat: flight.lat, lon: flight.lon, hex }}>{flight.callsign || flight.reg || hex}</Pin>}
      {hex && flight?.route && <><Pin to={flight.route.origin} className="port">{town(flight.route.origin)}</Pin><Pin to={flight.route.destination} className="port">{town(flight.route.destination)}</Pin></>}
    </main>
  );
}

function Tally() {
  const t = useTally();
  return t.routes > 0 && <p className="small">You have planned {t.routes === 1 ? "1 route" : `${t.routes} routes`}. In this simulation that {t.fuel_kg < 0 ? "costs" : "saves"} {n(Math.abs(t.fuel_kg))} kg of fuel and {n(Math.abs(t.co2_kg))} kg of CO₂{t.fuel_kg < 0 && ", to keep clear of storms"}.</p>;
}

const SHOW = 60;
function Sky({ f, kept, filter, setFilter, pick, now }: { f: Flights; kept: number[] | null; filter: Filter; setFilter: (f: Filter) => void; pick: (h: string) => void; now: number }) {
  const s = f.summary, only = (o: Filter["only"]) => setFilter({ ...filter, only: filter.only === o ? "all" : o });
  return (
    <>
      <p className="count"><b>{n(s.airborne)}</b> aircraft in the air</p>
      <p className="small">Reported by OpenSky {ago(Math.max(0, now / 1000 - f.at))}, and moved on along their headings since. A new report comes every {n(f.every_s / 60)} minutes.</p>
      <div className="field"><label htmlFor="find">Find a flight</label><input id="find" type="search" placeholder="Flight, registration, type or country" autoComplete="off" spellCheck={false} value={filter.text} onChange={(e) => setFilter({ ...filter, text: e.target.value })} /></div>
      <div className="row">
        <Button aria-pressed={filter.only === "contrail"} onClick={() => only("contrail")}>Leaving trails {n(s.contrails)}</Button>
        <Button aria-pressed={filter.only === "danger"} onClick={() => only("danger")}>In a storm or warning {n(s.in_danger)}</Button>
        <Button aria-pressed={filter.only === "emergency"} onClick={() => only("emergency")}>Emergencies {n(s.emergencies.length)}</Button>
      </div>
      {kept ? <>
        <p className="small" aria-live="polite">{kept.length ? `${n(kept.length)} found${kept.length > SHOW ? `, the first ${SHOW} listed` : ""}` : "Nothing in the air matches."}</p>
        <ul className="list">{kept.slice(0, SHOW).map((i) => <li key={f.hex[i]}><button type="button" onClick={() => pick(f.hex[i])}><b>{f.callsign[i] || f.reg[i] || f.hex[i]}</b><span>{f.type[i] || "Unknown type"}</span><span>{n(f.alt_ft[i])} ft</span></button></li>)}</ul>
      </> : <>
        <dl className="facts">
          <div><dt>Fuel burnt</dt><dd>{n(s.fuel_kg_s)} kg/s</dd></div>
          <div><dt>CO₂</dt><dd>{n(s.co2_t_h)} t/h</dd></div>
          <div><dt>Flown together</dt><dd>{n(s.km_per_s)} km/s</dd></div>
        </dl>
        <Bars name="Most common types" rows={s.by_type} pick={(text) => setFilter({ ...filter, text })} />
        <Bars name="Registered in" rows={s.by_country} pick={(text) => setFilter({ ...filter, text })} />
        <Bars name="By height" rows={s.by_height} />
        <p className="small">Fuel is modelled for {n(s.modelled)} of {n(s.airborne)}. Grey ones have no published model.</p>
      </>}
    </>
  );
}
function Bars({ name, rows, pick }: { name: string; rows: [string, number][]; pick?: (name: string) => void }) {
  const top = Math.max(...rows.map((r) => r[1]), 1);
  return (
    <section className="bars"><h2>{name}</h2><ul>{rows.slice(0, 6).map(([k, v]) => {
      const row = <><span>{k}</span><i style={{ "--v": v / top } as React.CSSProperties} /><b>{n(v)}</b></>;
      return <li key={k}>{pick ? <button type="button" onClick={() => pick(k)}>{row}</button> : <div>{row}</div>}</li>;
    })}</ul></section>
  );
}

function Card({ hex, flight: f, error, now, onClose }: { hex: string; flight: Flight | null; error: string | null; now: number; onClose: () => void }) {
  const { plan, busy, error: refused, go } = usePlan();
  const back = <button type="button" className="back" onClick={onClose}>Back to all flights</button>;
  if (!f) return <>{back}<p className="lede" aria-live="polite">{error ?? `Looking up ${hex}.`}</p></>;
  const r = f.route, facts: [string, string | null][] = [
    ["Height", `${n(f.alt_ft)} ft`], ["Speed", `${kmh(f.speed_kt)} km/h${f.mach ? `, Mach ${f.mach.toFixed(2)}` : ""}`], ["Heading", compass(f.track)],
    ["Climb", Math.abs(f.climb_fpm) < 100 ? "Level" : `${f.climb_fpm > 0 ? "Up" : "Down"} ${n(Math.abs(f.climb_fpm))} ft/min`],
    ["Cleared height", f.selected_alt_ft ? `${n(f.selected_alt_ft)} ft` : null],
    ["Burning", f.fuel_kg_h === null ? null : `${n(f.fuel_kg_h)} kg/h`], ["CO₂", f.co2_kg_h === null ? null : `${n(f.co2_kg_h)} kg/h`], ["Burnt so far", f.burnt_kg === null ? null : `${tonnes(f.burnt_kg)} t`],
    ["Wind", f.wind_kt === null || f.wind_from === null ? null : `${kmh(f.wind_kt)} km/h from the ${compass(f.wind_from)}`], ["Outside", f.temp_c === null ? null : `${n(f.temp_c)} °C`], ["Trail", f.contrail === null ? null : f.contrail ? "Likely to last" : "Unlikely"],
    ["Registration", f.reg || null], ["Registered in", f.country], ["Squawk", f.squawk || null],
  ];
  return (
    <>
      {back}
      <h2 className="flight">{f.callsign || f.reg || hex}</h2>
      <p>{[f.type_name ?? f.type, f.operator].filter(Boolean).join(", ") || "Unknown type"}</p>
      {f.emergency && <p className="bad">Emergency: {f.emergency}</p>}
      {r ? <div className="trip"><p><b>{town(r.origin)}</b><b>{town(r.destination)}</b></p><i style={{ "--v": r.done } as React.CSSProperties} /><p><span>{n(r.km * r.done)} km flown</span><span>{r.left_min === null ? `${n(r.left_km)} km to go` : `${hours(r.left_min)} to go`}</span></p></div>
        : f.took_off_from ? <p>Took off from {town(f.took_off_from)}. Where it is going isn’t known.</p> : <p>Its route isn’t known.</p>}
      <dl className="facts">{facts.map(([k, v]) => v && <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {f.warnings.map((w, i) => <p key={i} className="warned">{hazard(w.hazard)} warning, {w.where}, up to {n(w.top_ft)} ft</p>)}
      {r && f.alt_ft >= 25000 && km(f.lat, f.lon, r.destination.lat, r.destination.lon) > 600 && <Button disabled={busy} onClick={() => go({ origin: [f.lat, f.lon], destination: [r.destination.lat, r.destination.lon], ...(f.type && { aircraft: f.type }), altitude_ft: f.alt_ft })}>{busy ? "Working it out" : "Find a better way from here"}</Button>}
      {refused && <p className="bad">{refused}</p>}
      {plan && <Answer plan={plan} busy={busy} />}
      <p className="small">{f.source === "transponder" ? "Heard from its transponder" : "From the last whole-sky report"} {ago(Math.max(0, now / 1000 - f.at))}, at {place(f.lat, f.lon)}.{error && ` ${error}`}</p>
    </>
  );
}
