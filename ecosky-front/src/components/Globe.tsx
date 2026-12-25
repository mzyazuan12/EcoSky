"use client";
import { createPortal } from "react-dom";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { calm, judge } from "@/lib/device";
import { current, listen, start, useLive } from "@/lib/live";
import { n } from "@/lib/words";
import { World, type Anchor } from "@/world";

/** undefined while deciding, null when this device can't draw the globe. */
const Context = createContext<World | null | undefined>(undefined);
export const useWorld = () => useContext(Context);

export function Globe({ children }: { children: ReactNode }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [world, setWorld] = useState<World | null | undefined>(undefined);
  useEffect(() => {
    start();
    const level = judge();
    let w: World | null = null, gone = false;
    try { if (level !== "off") w = new World(canvas.current!, level, calm()); } catch { /* no context left to draw with */ }
    document.documentElement.classList.toggle("nogl", !w);
    let seen: Partial<ReturnType<typeof current>> = {};
    const feed = () => {
      const now = current();
      if (now.flights && now.flights !== seen.flights) w?.planes.set(now.flights);
      if (now.sky && now.sky !== seen.sky) w?.sky.setSky(now.sky);
      if (now.warnings && now.warnings !== seen.warnings) w?.sky.setWarnings(now.warnings);
      seen = now;
    };
    const quit = listen(feed); feed();
    (w ? w.load() : Promise.resolve()).catch(() => {}).finally(() => { if (!gone) setWorld(w); });
    return () => { gone = true; quit(); w?.dispose(); };
  }, []);
  return (
    <Context.Provider value={world}>
      <canvas ref={canvas} id="world" aria-label="Globe with every aircraft in the air" role="img" />
      {children}
      <Veil ready={world !== undefined} />
    </Context.Provider>
  );
}

/** The opening count is the number of aircraft that have really arrived. */
function Veil({ ready }: { ready: boolean }) {
  const { flights, error } = useLive(), total = flights?.summary.airborne ?? 0;
  const [shown, setShown] = useState(0), [late, setLate] = useState(false);
  useEffect(() => { const t = setTimeout(() => setLate(true), 9000); return () => clearTimeout(t); }, []);
  useEffect(() => {
    if (!total) return;
    const from = performance.now(), length = calm() ? 1 : 900; let id = 0;
    const step = (t: number) => { const k = Math.min(1, Math.max(0, (t - from) / length)); setShown(Math.round(total * (1 - (1 - k) ** 3))); if (k < 1) id = requestAnimationFrame(step); };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
  }, [total]);
  const open = ready && ((total > 0 && shown >= total) || error !== null || late);
  useEffect(() => { document.documentElement.classList.toggle("ready", open); }, [open]);
  return (
    <div id="veil" aria-hidden={open}>
      <p><span id="veil-n">{n(shown)}</span><span className="veil-t">{total ? "aircraft in the air" : "Asking who is in the air"}</span></p>
    </div>
  );
}

/** A label that stays on a place or an aircraft. */
export function Pin({ to, children, className = "" }: { to: Anchor; children: ReactNode; className?: string }) {
  const world = useWorld(), el = useRef<HTMLDivElement>(null), { lat, lon, feet, hex } = to;
  useEffect(() => (world ? world.pin(el.current!, { lat, lon, feet, hex }) : undefined), [world, lat, lon, feet, hex]);
  // On the body, because a moved parent would shift a fixed element with it.
  return createPortal(<div ref={el} className={`pin ${className}`}>{children}</div>, document.body);
}
