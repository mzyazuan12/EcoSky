export const EARTH_KM = 6371;
export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const damp = (a: number, b: number, k: number, dt: number) => a + (b - a) * (1 - Math.exp(-k * dt));
/** The way round from one longitude to another that is never more than half the world. */
export const turn = (from: number, to: number) => ((((to - from + 180) % 360) + 360) % 360) - 180;

export type Vec = [number, number, number];
const RAD = Math.PI / 180;

export function onBall(lat: number, lon: number, r = 1): Vec {
  const a = lat * RAD, b = lon * RAD;
  return [Math.cos(a) * Math.cos(b) * r, Math.sin(a) * r, -Math.cos(a) * Math.sin(b) * r];
}
export function offBall([x, y, z]: Vec): [number, number] {
  return [Math.asin(clamp(y / Math.hypot(x, y, z), -1, 1)) / RAD, Math.atan2(-z, x) / RAD];
}
/** Unit vector along the ground for a compass course. */
export function heading(lat: number, lon: number, course: number): Vec {
  const a = lat * RAD, b = lon * RAD, c = course * RAD, n = Math.cos(c), e = Math.sin(c);
  return [-Math.sin(a) * Math.cos(b) * n - Math.sin(b) * e, Math.cos(a) * n, Math.sin(a) * Math.sin(b) * n - Math.cos(b) * e];
}
export function km(lat1: number, lon1: number, lat2: number, lon2: number) {
  const p = onBall(lat1, lon1), q = onBall(lat2, lon2);
  return 2 * EARTH_KM * Math.asin(clamp(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) / 2));
}
/** Points along the shortest line between two places, about every `step` km. */
export function greatCircle(a: [number, number], b: [number, number], step = 80): [number, number][] {
  const p = onBall(...a), q = onBall(...b);
  const angle = km(...a, ...b) / EARTH_KM, n = Math.max(1, Math.ceil((angle * EARTH_KM) / step));
  if (angle < 1e-6 || Math.PI - angle < 1e-6) return [a, b];
  return Array.from({ length: n + 1 }, (_, i) => {
    const u = Math.sin((1 - i / n) * angle) / Math.sin(angle), v = Math.sin((i / n) * angle) / Math.sin(angle);
    return offBall([p[0] * u + q[0] * v, p[1] * u + q[1] * v, p[2] * u + q[2] * v]);
  });
}
/** Where the sun stands overhead. */
export function sunAt(ms: number): [number, number] {
  const days = ms / 86400000 - 10957.5; // since noon on 1 January 2000
  const mean = (357.529 + 0.98560028 * days) * RAD, long = (280.459 + 0.98564736 * days) * RAD;
  const ecliptic = long + (1.915 * Math.sin(mean) + 0.02 * Math.sin(2 * mean)) * RAD, tilt = 23.439 * RAD;
  const right = Math.atan2(Math.cos(tilt) * Math.sin(ecliptic), Math.cos(ecliptic)) / RAD;
  const sidereal = 280.46062 + 360.98564737 * days;
  return [Math.asin(Math.sin(tilt) * Math.sin(ecliptic)) / RAD, turn(0, right - sidereal)];
}
