import { afterEach, describe, expect, it, vi } from "vitest";
import { sift } from "@/components/Live";
import { Planes } from "@/world/planes";
import { ways, type WaySpec } from "@/world/ways";
import { ask, type Airport, type Flights, type Near, type Plan } from "./api";
import { frameTrip } from "./frame";
import { greatCircle, heading, km, offBall, onBall, sunAt, turn } from "./math";
import { pacer } from "./pace";
import { match, verdict } from "./plan";
import { ago, compass, hours, percent, place, signed, tonnes, town } from "./words";

const LHR: [number, number] = [51.4706, -0.4619], JFK: [number, number] = [40.6398, -73.7789];

describe("math", () => {
  it("measures London to New York", () => expect(km(...LHR, ...JFK)).toBeCloseTo(5540, -1));
  it("goes to the globe and back, at the poles and the date line too", () => {
    for (const [lat, lon] of [LHR, JFK, [90, 0], [-90, 0], [0, 179.9], [-33.9, 151.2]]) {
      const [a, b] = offBall(onBall(lat, lon, 1.7));
      expect(a).toBeCloseTo(lat, 5);
      if (Math.abs(lat) < 90) expect(b).toBeCloseTo(lon, 5);
    }
  });
  it("turns the short way across the date line", () => {
    expect(turn(179, -179)).toBe(2);
    expect(turn(-179, 179)).toBe(-2);
  });
  it("points the way an aircraft is heading", () => {
    const [x, y, z] = onBall(...LHR), h = heading(...LHR, 90), step = 0.001;
    const [lat, lon] = offBall([x + h[0] * step, y + h[1] * step, z + h[2] * step]);
    expect(lat).toBeCloseTo(LHR[0], 3);
    expect(lon).toBeGreaterThan(LHR[1]);
  });
  it("draws a great circle that starts and ends where it should, evenly spaced", () => {
    const line = greatCircle(LHR, JFK), steps = line.slice(1).map((p, i) => km(...line[i], ...p));
    expect(line[0][0]).toBeCloseTo(LHR[0]); expect(line.at(-1)![1]).toBeCloseTo(JFK[1]);
    expect(Math.max(...steps) - Math.min(...steps)).toBeLessThan(0.01);
    expect(steps.reduce((a, b) => a + b)).toBeCloseTo(km(...LHR, ...JFK), 3);
  });
  it("copes with no distance and with opposite sides of the world", () => {
    for (const line of [greatCircle(LHR, LHR), greatCircle([0, 0], [0, 180])]) expect(line.flat().every(Number.isFinite)).toBe(true);
  });
  it("puts the sun over the tropics at the solstices and near Greenwich at noon", () => {
    const [june, lon] = sunAt(Date.UTC(2026, 5, 21, 12));
    expect(june).toBeCloseTo(23.44, 1); expect(Math.abs(lon)).toBeLessThan(5);
    expect(sunAt(Date.UTC(2026, 11, 21, 21))[0]).toBeCloseTo(-23.44, 1);
  });
  it("frames any trip with finite numbers", () => {
    for (const small of [true, false]) for (const p of [frameTrip(LHR, JFK, small), frameTrip(LHR, LHR, small), frameTrip([0, 0], [0, 180], small)]) expect(Object.values(p).every(Number.isFinite)).toBe(true);
  });
});

describe("words", () => {
  it("never writes minus zero", () => { expect(percent(-0.04)).toBe("0.0%"); expect(percent(-1.26)).toBe("−1.3%"); });
  it("keeps the sign", () => { expect(signed(-1.94)).toBe("−1.9"); expect(signed(2)).toBe("+2.0"); });
  it("carries minutes into hours", () => { expect(hours(59.4)).toBe("59 min"); expect(hours(59.6)).toBe("1 h 0 min"); expect(hours(436)).toBe("7 h 16 min"); });
  it("says how long ago", () => expect([5, 60, 1500, 6000].map(ago)).toEqual(["just now", "a minute ago", "25 minutes ago", "2 hours ago"]));
  it("names directions and places", () => { expect([359, 45, -90].map(compass)).toEqual(["north", "north-east", "west"]); expect(place(-33.9, 151.2)).toBe("34° south, 151° east"); });
  it("writes small loads with a decimal and big ones without", () => { expect(tonnes(36540)).toBe("36.5"); expect(tonnes(1234567)).toBe("1,235"); });
  it("drops districts from a city", () => { expect(town({ city: "Paris (Roissy-en-France, Val-d'Oise)", name: "" })).toBe("Paris"); expect(town({ city: "", name: "Ben Gurion" })).toBe("Ben Gurion"); });
});

describe("the verdict on a route", () => {
  const plan = (chosen: string, fuel: number, minutes: number, storm: number) => ({ chosen, routes: { direct: { fuel_kg: 50000, minutes: 400, storm_km: 300 }, agent: { fuel_kg: fuel, minutes, storm_km: storm } } }) as unknown as Plan;
  it("says what the agent saves", () => expect(verdict(plan("agent", 49000, 390, 0))).toBe("The agent’s route burns 1,000 kg less fuel than the shortest line and lands 10 min sooner. It also stays out of 300 km of storms."));
  it("says more when a way round a storm burns more", () => expect(verdict(plan("agent", 50350, 412, 0))).toBe("The agent’s route burns 350 kg more fuel than the shortest line and takes 12 min longer, to stay out of 300 km of storms."));
  it("counts the minutes between the times the table shows", () => expect(verdict(plan("agent", 50350, 401.6, 0))).toContain("2 min longer"));
  it("agrees with the rounded times in the table, 5 h 16 min and 5 h 17 min", () => expect(verdict({ chosen: "agent", routes: { direct: { fuel_kg: 1000, minutes: 315.6, storm_km: 300 }, agent: { fuel_kg: 1046, minutes: 317.2, storm_km: 0 } } } as unknown as Plan)).toContain("1 min longer"));
  it("says when the shortest line is best",() => expect(verdict(plan("direct", 51000, 400, 300))).toContain("nothing better"));
});

describe("drawing less when frames are late", () => {
  const run = (cost: (scale: number) => number, frames = 3000) => { const pace = pacer(); let scale = 1; for (let i = 0; i < frames; i++) scale = pace(cost(scale)); return scale; };
  it("leaves a fast screen alone", () => expect(run(() => 16.7)).toBe(1));
  it("gives up when fewer pixels don't help, as with a capped frame rate", () => expect(run(() => 33.3)).toBe(1));
  it("keeps the cuts that help", () => { const s = run((scale) => 40 * scale * scale); expect(s).toBeLessThan(0.8); expect(40 * s * s).toBeLessThan(24); });
  it("keeps what helped when a further cut doesn't", () => expect(run((scale) => (scale < 1 ? 33.3 : 60))).toBe(0.75));
});

describe("the globe's lines and aircraft", () => {
  it("redraws a route that changed only in the middle", () => {
    const w = ways(), route = (lat: number): WaySpec[] => [{ id: "agent", look: "chosen", path: [[51, 0, 0], [lat, -40, 36000], [40, -73, 0]] }];
    w.set(route(55), 0); const first = w.group.children[0];
    w.set(route(55), 1); expect(w.group.children[0]).toBe(first);
    w.set(route(58), 2); expect(w.group.children[0]).not.toBe(first);
  });
  it("dims aircraft that arrive while others are picked out", () => {
    const planes = new Planes({ value: 1000 }), shown = () => { const a = planes.points.geometry.attributes.aLook; return [...Array(planes.count).keys()].map((i) => a.getW(i) === 1); };
    const near = (hex: string): Near => ({ hex, lat: 50, lon: 0, alt_ft: 36000, speed_kt: 450, track: 90, climb_fpm: 0, at: Date.now() / 1000 }) as Near;
    planes.refresh([near("a"), near("b")]); planes.only((i) => i === 0); planes.refresh([near("c")]);
    expect(shown()).toEqual([true, false, false]);
    planes.only(null); planes.refresh([near("d")]);
    expect(shown()).toEqual([true, true, true, true]);
  });
});

describe("airport search", () => {
  const port = (iata: string, city: string, name = `${city} Airport`, large = true): Airport => ({ iata, city, name, large, lat: 0, lon: 0 }) as Airport;
  const list = [port("LCY", "London", "London City", false), port("LHR", "London", "London Heathrow"), port("GRU", "São Paulo", "Guarulhos"), port("SAO", "Saoner", "Saoner", false), port("YXU", "London", "London, Ontario", false)];
  it("finds a code first", () => expect(match(list, " lhr ")[0].iata).toBe("LHR"));
  it("puts big airports before small ones in the same city", () => expect(match(list, "lond")[0].iata).toBe("LHR"));
  it("ignores accents", () => expect(match(list, "sao paulo")[0].iata).toBe("GRU"));
  it("gives nothing for nothing", () => { expect(match(list, "   ")).toEqual([]); expect(match(list, "zzzz(")).toEqual([]); expect(match([], "l")).toEqual([]); });
});

describe("live filters", () => {
  const sky = {
    hex: ["4ca1d2", "a835af", "40621d"], callsign: ["RYR81K", "UAL901", ""], country: ["Ireland", "United States", "United Kingdom"], type: ["B738", "B77W", "A320"], reg: ["EI-DWX", "N2140U", "G-EUUA"],
    contrail: [1, 2], danger: [], summary: { emergencies: [{ hex: "40621d", callsign: "", what: "" }, { hex: "gone00", callsign: "", what: "" }] },
  } as unknown as Flights;
  it("shows every aircraft until someone filters", () => expect(sift(sky, { text: "  ", only: "all" })).toBeNull());
  it("finds by callsign, registration, address, type and country", () => {
    for (const [text, found] of [["ual", [1]], ["g-eu", [2]], ["4CA1D2", [0]], ["b738", [0]], ["united", [1, 2]], ["zz(", []]] as const) expect(sift(sky, { text, only: "all" })).toEqual(found);
  });
  it("combines the search with a filter", () => expect(sift(sky, { text: "united k", only: "contrail" })).toEqual([2]));
  it("skips an emergency whose aircraft has left the picture", () => expect(sift(sky, { text: "", only: "emergency" })).toEqual([2]));
  it("can keep nothing at all", () => expect(sift(sky, { text: "", only: "danger" })).toEqual([]));
});

describe("asking the server", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (body: string, status = 200) => vi.stubGlobal("fetch", async () => new Response(body, { status }));
  it("passes on what the server says went wrong", async () => { answer('{"error":"There is no such airport"}', 400); await expect(ask("routes", {})).rejects.toThrow("There is no such airport"); });
  it("explains an error page and a broken answer", async () => {
    answer("<h1>bad gateway", 502); await expect(ask("flights")).rejects.toThrow("isn’t answering");
    answer("{half"); await expect(ask("flights")).rejects.toThrow("isn’t answering");
  });
  it("explains a lost connection", async () => { vi.stubGlobal("fetch", async () => { throw new TypeError("failed"); }); await expect(ask("flights")).rejects.toThrow("can’t be reached"); });
  it("stays quiet when the page itself cancels", async () => {
    vi.stubGlobal("fetch", async () => { throw new DOMException("stopped", "AbortError"); });
    await expect(ask("flights", undefined, AbortSignal.abort())).rejects.toThrow("stopped");
  });
});
