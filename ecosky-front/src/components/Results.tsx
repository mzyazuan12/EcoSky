"use client";
import { useEffect, useMemo, useState, type PointerEvent } from "react";
import { ask, type Measured } from "@/lib/api";
import { n, percent } from "@/lib/words";

const W = 640, H = 460, L = 46, B = 44, T = 12, R = 12;

/** What the agent managed on days of weather it was never trained on. */
export function Results() {
  const [m, setM] = useState<Measured | null>(null), [error, setError] = useState<string | null>(null);
  useEffect(() => { ask<Measured>("results").then(setM, (e: Error) => setError(e.message)); }, []);
  if (!m) return <><h2>How good is it, really?</h2><p className="lede">{error ?? "Loading the measurements."}</p></>;
  const { all } = m, storms = all.storm_km.direct > 0 ? 100 * (1 - all.storm_km.ecosky / all.storm_km.direct) : 0;
  return (
    <>
      <h2>It saves {percent(all.fuel_saved.ecosky)} on average</h2>
      <div className="two">
        <div>
          <p className="lede">We flew {n(all.flights)} random flights through {m.days} days of past weather the agent had never seen. Taking its route when that is better, and the shortest line when it isn’t, burns {percent(all.fuel_saved.ecosky)} less fuel than always flying the shortest line. The best routes on the same grid would save {percent(all.fuel_saved.best)}.</p>
          <p>The agent beat the shortest line on {n(all.agent_won)} of the {n(all.flights)}. Left to itself on every flight it would {all.fuel_saved.agent >= 0 ? "save" : "waste"} {percent(Math.abs(all.fuel_saved.agent))}. The distance flown through forecast storms {storms >= 0 ? "fell" : "rose"} by {n(Math.abs(storms))}%.</p>
          <table>
            <caption>By length of trip</caption>
            <thead><tr><th>Distance</th><th>Flights</th><th>EcoSky saves</th><th>Best possible</th></tr></thead>
            <tbody>{m.bands.map((b) => <tr key={b.from_km}><th scope="row">{b.from_km === 0 ? `Under ${n(b.to_km)} km` : b === m.bands.at(-1) ? `Over ${n(b.from_km)} km` : `${n(b.from_km)} to ${n(b.to_km)} km`}</th><td>{n(b.flights)}</td><td>{percent(b.fuel_saved.ecosky)}</td><td>{percent(b.fuel_saved.best)}</td></tr>)}</tbody>
          </table>
        </div>
        <Chart m={m} />
      </div>
      <div className="limits">
        <h3>What these numbers leave out</h3>
        <p>Airlines already plan around the wind, so this is a saving against the shortest line and not against what they fly today.</p>
        <p>Air traffic control, closed airspace and airway fees aren’t in the model. EcoSky counts the aircraft near each route, but the agent doesn’t steer around them.</p>
        <p>Fuel comes from a published model, not from the aircraft. Never use any of this to fly.</p>
      </div>
    </>
  );
}

function Chart({ m }: { m: Measured }) {
  const [hot, setHot] = useState<number | null>(null), list = m.flights;
  const { x, y, ticks, low } = useMemo(() => {
    const top = Math.ceil(Math.max(...list.map((f) => Math.max(f.best, f.agent))) / 2) * 2, low = Math.floor(Math.min(0, ...list.map((f) => f.agent)) / 2) * 2, step = top > 16 ? 5 : 2;
    const x = (v: number) => L + (Math.max(0, v) / top) * (W - L - R), y = (v: number) => T + ((top - v) / (top - low)) * (H - T - B);
    return { x, y, low, ticks: Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => i * step) };
  }, [list]);
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), px = ((e.clientX - r.left) / r.width) * W, py = ((e.clientY - r.top) / r.height) * H;
    let best: number | null = null, near = 26;
    list.forEach((f, i) => { const d = Math.hypot(x(f.best) - px, y(f.agent) - py); if (d < near) { near = d; best = i; } });
    setHot(best);
  };
  const end = ticks[ticks.length - 1], f = hot === null ? null : list[hot];
  return (
    <figure className="chart">
      <figcaption>Each dot is one test flight. On the line, the agent found the best route there was.</figcaption>
      <div className="plot">
        <svg viewBox={`0 0 ${W} ${H}`} onPointerMove={move} onPointerDown={move} onPointerLeave={() => setHot(null)} role="img" aria-label={`Scatter chart of ${list.length} flights: saving found by the agent against the best possible saving. The table beside it gives the averages.`}>
          {ticks.map((t) => <g key={t}><line className="grid" x1={L} x2={W - R} y1={y(t)} y2={y(t)} /><text x={L - 8} y={y(t) + 4} textAnchor="end">{t}%</text><text x={x(t)} y={H - B + 20} textAnchor="middle">{t}%</text></g>)}
          <line className="axis" x1={L} x2={W - R} y1={y(Math.max(0, low))} y2={y(Math.max(0, low))} />
          <line className="ideal" x1={x(0)} y1={y(0)} x2={x(end)} y2={y(end)} />
          {list.map((d, i) => <circle key={i} cx={x(d.best)} cy={y(d.agent)} r={3} />)}
          {f && <circle className="hot" cx={x(f.best)} cy={y(f.agent)} r={6} />}
          <text className="name" x={(L + W - R) / 2} y={H - 4} textAnchor="middle">Best possible saving</text>
        </svg>
        <span className="axis-y">Saving the agent found</span>
        {f && <p className="tip" style={{ left: `${(x(f.best) / W) * 100}%`, top: `${(y(f.agent) / H) * 100}%`, translate: `${x(f.best) > W / 2 ? "calc(-100% - 14px)" : "14px"} -50%` }}><b>{percent(f.agent)} of {percent(f.best)}</b>{f.from} to {f.to}, {n(f.km)} km<br />{f.aircraft}, {new Date(f.day * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}</p>}
      </div>
      <p className="small">Savings here count fuel, plus half as much again for every kilometre inside a storm.</p>
    </figure>
  );
}
