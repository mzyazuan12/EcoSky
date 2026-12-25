import { clamp, greatCircle, km } from "./math";
import type { Pose } from "@/world";

/** The view that fits a trip between two places, beside a panel on a wide screen and above it on a narrow one. */
export function frameTrip(a: [number, number], b: [number, number], narrow: boolean): Pose {
  const line = greatCircle(a, b, 80), [lat, lon] = line[Math.floor(line.length / 2)], span = km(...a, ...b) / 6371;
  // On a trip most of the way round the world, both ends can't be in view at once, so this stops at the whole globe.
  return { lat: clamp(lat, -70, 70), lon, dist: clamp(span * (narrow ? 3.5 : 2.1), 0.35, narrow ? 4 : 3), tilt: 0, x: narrow ? 0 : 0.36, y: narrow ? 0.45 : 0 };
}
export const narrow = () => innerWidth <= 860;
