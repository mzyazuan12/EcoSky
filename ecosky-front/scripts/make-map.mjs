// Turns Natural Earth's country shapes into the two small files the globe draws from:
//   land.bin   one bit per point of an even spiral over the sphere, set where there is land
//   borders.bin   coasts and borders as runs of [count, lon, lat, lon, lat, ...], in 16-bit steps
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { mesh, feature } from "topojson-client";

const SPOTS = 220_000; // the same number is in src/world/ground.ts
const world = JSON.parse(readFileSync(createRequire(import.meta.url).resolve("world-atlas/countries-50m.json"), "utf8"));

// For every tenth of a degree of latitude, the longitudes where it crosses a coast.
const ROWS = 1800;
const crossings = Array.from({ length: ROWS }, () => []);
const { geometry, geometries } = feature(world, world.objects.land);
const shapes = geometry ? [geometry] : geometries ?? feature(world, world.objects.land).features.map((f) => f.geometry);
for (const ring of shapes.flatMap((g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates)).flat()) {
  for (let i = 1; i < ring.length; i++) {
    const [[x1, y1], [x2, y2]] = [ring[i - 1], ring[i]];
    const [low, high] = [Math.min(y1, y2), Math.max(y1, y2)];
    for (let r = Math.max(0, Math.ceil((low + 90) * 10 - 0.5)); r < ROWS && (r + 0.5) / 10 - 90 < high; r++) {
      const y = (r + 0.5) / 10 - 90;
      crossings[r].push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
    }
  }
}
crossings.forEach((c) => c.sort((a, b) => a - b));

const bits = new Uint8Array(Math.ceil(SPOTS / 8));
let land = 0;
for (let i = 0; i < SPOTS; i++) {
  const lat = (Math.asin(1 - (2 * (i + 0.5)) / SPOTS) * 180) / Math.PI;
  const lon = (((i * 180 * (3 - Math.sqrt(5)) + 180) % 360) + 360) % 360 - 180;
  const before = crossings[Math.min(ROWS - 1, Math.floor((lat + 90) * 10))].filter((x) => x < lon).length;
  if (before % 2) { bits[i >> 3] |= 1 << (i & 7); land++; }
}
writeFileSync("public/land.bin", bits);

// Drop points that lie within about 3 km of the line without them (Douglas and Peucker).
function simplify(line, tolerance = 0.03) {
  const keep = new Set([0, line.length - 1]);
  const jobs = [[0, line.length - 1]];
  while (jobs.length) {
    const [a, b] = jobs.pop();
    const [dx, dy] = [line[b][0] - line[a][0], line[b][1] - line[a][1]];
    const length = Math.hypot(dx, dy);
    let far = tolerance, at = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = [line[i][0] - line[a][0], line[i][1] - line[a][1]];
      const d = length ? Math.abs(px * dy - py * dx) / length : Math.hypot(px, py);
      if (d > far) [far, at] = [d, i];
    }
    if (at > 0) { keep.add(at); jobs.push([a, at], [at, b]); }
  }
  return line.filter((_, i) => keep.has(i));
}
const seam = ([x, y]) => Math.abs(x) > 179.99 || y < -89.9;
const out = [];
for (const line of mesh(world, world.objects.countries).coordinates) {
  // The map's own cut along the date line is no coast.
  let run = [];
  const flush = () => { if (run.length > 1) out.push(simplify(run)); run = []; };
  line.forEach((p, i) => { if (i && seam(p) && seam(line[i - 1])) flush(); run.push(p); });
  flush();
}
const flat = out.flatMap((line) => [line.length, ...line.flatMap(([x, y]) => [Math.round(x * 182), Math.round(y * 182)])]);
writeFileSync("public/borders.bin", new Int16Array(flat));
console.log(`${land} land points, ${out.length} lines, ${flat.length * 2} bytes of borders`);
