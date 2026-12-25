"use client";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ask, type Flight, type Plan } from "@/lib/api";
import { calm } from "@/lib/device";
import { Director, type Key } from "@/lib/director";
import { frameTrip, narrow } from "@/lib/frame";
import { useLive } from "@/lib/live";
import { clamp, greatCircle, smooth, turn } from "@/lib/math";
import { ago, hours, kmh, n, place, tonnes, town } from "@/lib/words";
import { LIVE_LAYERS, type Layers, type Pose } from "@/world";
import type { WaySpec } from "@/world/ways";
import { GITHUB } from "./Bar";
import { Go, Words } from "./Bits";
import { Pin, useWorld } from "./Globe";
import { Planner, planWays } from "./Planner";
import { Results } from "./Results";

const POSE = ["lat", "lon", "dist", "tilt", "x", "y"] as const, LAYERS = Object.keys(LIVE_LAYERS) as (keyof Layers)[];
type Scene = { id: string; from: Pose; to?: Partial<Pose>; layers?: Partial<Layers> };

/** One pinned screen inside a taller section. */
function Chapter({ id, tall, children }: { id: string; tall: number; children: ReactNode }) {
  return <section className="ch" id={id} data-chapter={id} style={{ "--h": tall } as React.CSSProperties}><div className="stage">{children}</div></section>;
}

export function Story() {
  const world = useWorld(), { flights, sky, warnings, error, openedAt } = useLive(), root = useRef<HTMLElement>(null);
  const [active, setActive] = useState("hero"), [flight, setFlight] = useState<Flight | null>(null), [noFlight, setNoFlight] = useState(false), [plan, setPlan] = useState<Plan | null>(null);
  const [now, setNow] = useState(0), onPlan = useCallback((p: Plan | null) => setPlan(p), []);

  useEffect(() => { const tick = () => setNow(Date.now()); const t = setInterval(tick, 1000); tick(); return () => clearInterval(t); }, []);
  const some = flights !== null;
  useEffect(() => { if (!some) return; const c = new AbortController(); ask<Flight>("featured", undefined, c.signal).then(setFlight, () => { if (!c.signal.aborted) setNoFlight(true); }); return () => c.abort(); }, [some]);

  useEffect(() => {
    const page = root.current!, director = new Director(), shows = [...page.querySelectorAll<HTMLElement>("[data-show]")];
    const chapters = [...page.querySelectorAll<HTMLElement>("[data-chapter]")].map((e) => e.dataset.chapter!);
    let pose: (y: number) => number[], layers: (y: number) => number[];
    const build = () => {
      director.measure(page);
      const thin = narrow(), side = (v: number) => (thin ? 0 : v), up = (v: number) => (thin ? v : 0);
      const home = -new Date().getTimezoneOffset() / 4; // the visitor's own time zone, so the page opens over their part of the world
      const storm = sky && busiest(sky.storms), wet = sky && busiest(sky.contrail.flatMap((c, i) => (c && Math.abs(90 - Math.floor(i / sky.columns) * 2) < 60 ? [[90 - Math.floor(i / sky.columns) * 2, (i % sky.columns) * 2]] : [])));
      const trip = flight?.route && frameTrip([flight.route.origin.lat, flight.route.origin.lon], [flight.route.destination.lat, flight.route.destination.lon], thin);
      const asked = plan && frameTrip(ends(plan)[0], ends(plan)[1], thin);
      const scenes: Scene[] = [
        { id: "hero", from: { lat: 24, lon: home, dist: 1.25, tilt: 34, x: 0, y: thin ? -0.1 : -0.42 }, to: { lat: 34 } },
        { id: "burn", from: { lat: 42, lon: home + 60, dist: thin ? 1.9 : 1.15, tilt: 8, x: side(0.4), y: up(0.35) }, to: { lon: home + 84 } },
        { id: "wind", from: { lat: sky ? sky.peak.lat * 0.8 : 40, lon: sky?.peak.lon ?? 150, dist: thin ? 2 : 1.3, tilt: 12, x: side(-0.38), y: up(0.35) }, layers: { all: 0.22, wind: 1 } },
        { id: "storms", from: { lat: (storm?.[0] ?? 5) - 6, lon: storm?.[1] ?? 110, dist: thin ? 1.1 : 0.72, tilt: 40, x: side(0.36), y: up(0.3) }, to: { dist: thin ? 0.85 : 0.55 }, layers: { all: 0.16, danger: 1, storm: 1, warn: 1 } },
        { id: "trails", from: { lat: wet?.[0] ?? 45, lon: wet?.[1] ?? -40, dist: thin ? 1.7 : 1.05, tilt: 14, x: side(-0.36), y: up(0.35) }, layers: { all: 0.14, trails: 1, trail: 1 } },
        { id: "flight", from: trip ?? { lat: 40, lon: 20, dist: 2, tilt: 0, x: side(0.36), y: up(0.45) }, to: flight ? { lat: flight.lat, lon: flight.lon, dist: 0.2, tilt: 38 } : {}, layers: { all: 0.2 } },
        { id: "agent", from: asked ?? { lat: 48, lon: -40, dist: thin ? 2.2 : 1.5, tilt: 0, x: side(0.36), y: up(0.45) }, layers: { all: 0.35, storm: 0.7, wind: 0.25 } },
        { id: "results", from: { lat: 10, lon: -20, dist: 2.6, tilt: 0, x: 0, y: 0 } },
        { id: "end", from: { lat: 20, lon: home, dist: 1.5, tilt: 20, x: 0, y: thin ? 0 : -0.3 } },
      ];
      const keysOf = (name: "pose" | "layers") => {
        const keys: Key[] = []; let lon = scenes[0].from.lon;
        for (const s of scenes) for (const [q, extra] of [[s.id === "hero" ? 0 : 0.08, {}], [0.86, s.to ?? {}]] as const) {
          if (name === "layers") { const l = { ...LIVE_LAYERS, ...s.layers }; keys.push([s.id, q, LAYERS.map((k) => l[k])]); continue; }
          const p = { ...s.from, ...extra }; lon += turn(lon, p.lon); keys.push([s.id, q, POSE.map((k) => (k === "lon" ? lon : p[k]))]);
        }
        return keys;
      };
      pose = director.track(keysOf("pose")); layers = director.track(keysOf("layers")); look();
    };
    const look = () => {
      for (const el of shows) {
        const [a, b] = el.dataset.show!.split(",").map(Number), q = director.through(el.closest<HTMLElement>("[data-chapter]")!.dataset.chapter!, scrollY);
        const on = world === null || (q >= a && q <= b); el.classList.toggle("on", on); el.inert = !on;
      }
      setActive(chapters.findLast((id) => director.through(id, scrollY + innerHeight * 0.35) >= 0) ?? "hero");
    };
    build();
    const stop = world?.ride((t) => {
      const drift = calm() ? 0 : (1 - smooth(0, 0.9, director.through("hero", scrollY))) * Math.sin(t * 0.04) * 9;
      const p = Object.fromEntries(pose(scrollY).map((v, i) => [POSE[i], v])) as Pose;
      return { pose: { ...p, lat: clamp(p.lat, -80, 80), lon: p.lon + drift }, layers: Object.fromEntries(layers(scrollY).map((v, i) => [LAYERS[i], v])) as Layers };
    });
    addEventListener("scroll", look, { passive: true });
    const size = new ResizeObserver(build); size.observe(page);
    return () => { removeEventListener("scroll", look); size.disconnect(); stop?.(); };
  }, [world, sky, flight, plan]);

  useEffect(() => {
    if (!world) return;
    const lines: WaySpec[] = active === "agent" && plan ? planWays(plan) : active === "flight" && flight ? flightWays(flight) : [];
    world.ways.set(lines, world.now());
  }, [world, active, plan, flight]);

  const s = flights?.summary, left = flight?.route;
  return (
    <main id="main" ref={root}>
      <Chapter id="hero" tall={170}>
        <div className="hero on" data-show="-1,.7">
          <h1 aria-label="EcoSky"><span className="big" aria-hidden>{[..."EcoSky"].map((c, i) => <span className="c" key={i}><span style={{ "--i": i } as React.CSSProperties}>{c}</span></span>)}</span></h1>
          <div className="hero-foot">
            <p className="lede">{world === null ? "This browser can’t draw the globe, but everything below is live and the planner works." : "Every light is an aircraft in the air right now. The hotter it glows, the more fuel it is burning."}</p>
            <p>{s ? <>{n(s.airborne)} aircraft, reported by OpenSky {ago(Math.max(0, now / 1000 - flights.at))} and moved on along their headings since.</> : error ?? "Asking OpenSky who is in the air."}</p>
            <div className="acts"><Go href="/live">Open the live map</Go><Go href="/live?plan">Plan a route</Go></div>
          </div>
        </div>
      </Chapter>

      <Chapter id="burn" tall={230}>
        <div className="say l" data-show=".04,.94">
          <h2 className="giant">{s ? n(s.fuel_kg_s) : "…"}</h2>
          <p className="lede">kilograms of fuel burnt every second by the aircraft on this globe.</p>
          {s && <p>That is {n((s.fuel_kg_s * Math.max(0, now - openedAt)) / 1000)} kg since you opened this page, and {n(s.co2_t_h)} tonnes of CO₂ an hour. EcoSky works it out one aircraft at a time from its type, height, speed and climb. It can do that for {n(s.modelled)} of the {n(s.airborne)}.</p>}
        </div>
      </Chapter>

      <Chapter id="wind" tall={230}>
        <div className="say r" data-show=".04,.94">
          <h2><Words>The wind decides the way</Words></h2>
          <p className="lede">{sky ? <>At 34,000 feet the strongest wind on Earth is now {kmh(sky.peak.kt)} km/h, at {place(sky.peak.lat, sky.peak.lon)}.</> : "The wind forecast is still loading."}</p>
          <p>An airliner that rides it saves fuel. One that flies into it pays. These lines follow NOAA’s global forecast.</p>
        </div>
      </Chapter>
      {active === "wind" && sky && <Pin to={{ ...sky.peak, feet: 34000 }}>{kmh(sky.peak.kt)} km/h</Pin>}

      <Chapter id="storms" tall={230}>
        <div className="say l" data-show=".04,.94">
          <h2><Words>Storms close the shortest line</Words></h2>
          <p className="lede">{sky ? <>{n(sky.storms.length)} storm cells in the forecast are tall enough to reach cruising aircraft.</> : "The storm forecast is still loading."}</p>
          <p>{warnings ? <>The outlines are {n(warnings.length)} official warnings in force for thunderstorms, turbulence, ice, ash and mountain waves.{s && <> {n(s.in_danger)} aircraft are inside a warning or a forecast storm cell at their height. They are the violet ones.</>}</> : "The official warnings aren’t available right now."}</p>
        </div>
      </Chapter>

      <Chapter id="trails" tall={230}>
        <div className="say r" data-show=".04,.94">
          <h2><Words>Some air turns exhaust into cloud</Words></h2>
          <p className="lede">Where it is cold and damp enough, a jet leaves a trail that lasts for hours and holds heat in.</p>
          <p>{s ? <>The blue patches are that air. {n(s.contrails)} aircraft are flying through it now, by EcoSky’s estimate from the forecast.</> : "The blue patches are that air."}</p>
        </div>
      </Chapter>

      <Chapter id="flight" tall={280}>
        <div className="say l" data-show=".04,.94">
          {flight && left ? <>
            <h2>{town(left.origin)} to {town(left.destination)}</h2>
            <p className="lede">{left.airline ?? flight.operator ?? flight.callsign} {flight.callsign}, {flight.type_name ?? flight.type}, {n(left.km * left.done)} km into a {n(left.km)} km trip.</p>
            <dl className="facts">
              {flight.burnt_kg !== null && <div><dt>Burnt so far</dt><dd>{tonnes(flight.burnt_kg)} t</dd></div>}
              {flight.fuel_kg_h !== null && <div><dt>Burning now</dt><dd>{n(flight.fuel_kg_h)} kg/h</dd></div>}
              <div><dt>Height</dt><dd>{n(flight.alt_ft)} ft</dd></div>
              {left.left_min !== null && <div><dt>Still to go</dt><dd>{hours(left.left_min)}</dd></div>}
            </dl>
            <Go href={`/live?flight=${flight.hex}`}>Follow this flight</Go>
          </> : <>
            <h2><Words>Follow any one of them</Words></h2>
            <p className="lede">{noFlight || (error && !flights) ? "Click an aircraft on the live map to see its type, its route, its track so far and the fuel it has burnt." : "Looking up a long flight that is in the air now."}</p>
          </>}
        </div>
      </Chapter>
      {active === "flight" && flight && left && <>
        <Pin to={{ lat: flight.lat, lon: flight.lon, feet: flight.alt_ft, hex: flight.hex }}>{flight.callsign}</Pin>
        <Pin to={left.origin} className="port">{town(left.origin)}</Pin><Pin to={left.destination} className="port">{town(left.destination)}</Pin>
      </>}

      <Chapter id="agent" tall={300}>
        <div className="say l broad" data-show="-3,4">
          <h2><Words>Now find a better way</Words></h2>
          <p>Pick two airports. A learned agent flies the trip through the current forecast and is measured against the shortest line and the best route a full search can find.</p>
          {(active === "agent" || active === "flight" || plan) && <Planner first={["LHR", "JFK"]} shown={active === "agent"} onPlan={onPlan} />}
        </div>
      </Chapter>

      <section className="flow" id="results" data-chapter="results" data-tone="white"><Results /></section>

      <section className="flow" id="sources" data-chapter="sources" data-tone="black">
        <h2>Where it all comes from</h2>
        <ul className="index">{SOURCES.map(([name, what, how, url]) => <li key={name}><div className="item"><h3>{name}</h3><p>{what}<small>{how}</small></p><a className="y" href={url}>Source</a></div></li>)}</ul>
      </section>

      <Chapter id="end" tall={160}>
        <div className="end" data-show=".0,2">
          <h2><Words>Go and find a flight</Words></h2>
          <div className="acts"><Go href="/live">Open the live map</Go><a className="btn" href={GITHUB}>Read the code</a></div>
        </div>
      </Chapter>
    </main>
  );
}

const ends = (p: Plan): [[number, number], [number, number]] => { const w = p.routes.direct.path, a = w[0], b = w[w.length - 1]; return [[a[0], a[1]], [b[0], b[1]]]; };

export function flightWays(f: Flight): WaySpec[] {
  const here: [number, number, number] = [f.lat, f.lon, f.alt_ft], to = f.route?.destination;
  return [
    ...(f.flown.length > 1 ? [{ id: "flown", path: f.flown, look: "flown" as const }] : []),
    ...(to ? [{ id: "ahead", path: ahead(here, [to.lat, to.lon]), look: "ahead" as const }] : []),
  ];
}
/** The shortest line on from here, at the height the aircraft has now. */
function ahead(here: [number, number, number], to: [number, number]): [number, number, number][] {
  return greatCircle([here[0], here[1]], to).map(([a, b]) => [a, b, here[2]]);
}

/** The point with the most others within about 15 degrees of it. */
function busiest(points: number[][]): number[] | null {
  let best: number[] | null = null, most = 0;
  for (const p of points.filter((_, i) => i % Math.ceil(points.length / 200) === 0)) {
    const near = points.filter((q) => Math.abs(q[0] - p[0]) < 15 && Math.abs(turn(q[1], p[1])) < 15).length;
    if (near > most) { most = near; best = p; }
  }
  return best;
}

const SOURCES: [string, string, string, string][] = [
  ["OpenSky Network", "Where every aircraft is, how it is moving and the track it has flown.", "A new snapshot of the whole sky every 15 minutes, or every 90 seconds with a free OpenSky account.", "https://opensky-network.org"],
  ["adsb.lol", "Fresh positions and cockpit settings close up.", "Asked again every 10 seconds for the part of the map you zoom in to.", "https://adsb.lol"],
  ["adsbdb", "Which airports a flight number runs between.", "Checked against where the aircraft really took off, because flight numbers get reused.", "https://www.adsbdb.com"],
  ["tar1090-db", "The type and registration of each aircraft.", "Refreshed once a month.", "https://github.com/wiedehopf/tar1090-db"],
  ["NOAA GFS", "Wind, temperature and humidity at five cruising heights, and how tall the storms are.", "The newest forecast, on a one-degree grid.", "https://www.nco.ncep.noaa.gov/pmb/products/gfs/"],
  ["Aviation Weather Center", "Official warnings for storms, turbulence, ice, ash and mountain waves.", "Checked every 10 minutes.", "https://aviationweather.gov"],
  ["Open-Meteo", "Thunderstorm forecasts along the route you plan.", "Ten points on the way, each at the hour the aircraft would be there.", "https://open-meteo.com"],
  ["Poll and Schumann", "How much fuel each type of aircraft burns.", "A published performance model for 68 aircraft types, with tables from the open-source pycontrails project.", "https://py.contrails.org"],
];
