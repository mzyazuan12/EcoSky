import * as THREE from "three";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { onBall, smooth } from "@/lib/math";
import { lift } from "./planes";

export type Look = "chosen" | "plain" | "best" | "flown" | "ahead";
export type WaySpec = { id: string; path: [number, number, number?][]; look: Look };

const STYLE: Record<Look, { color: number; width: number; opacity: number; dash?: [number, number] }> = {
  chosen: { color: 0xffffff, width: 3, opacity: 1 },
  plain: { color: 0xffffff, width: 1.5, opacity: 0.75, dash: [0.006, 0.005] },
  best: { color: 0x9fd4ff, width: 1.5, opacity: 0.85 },
  flown: { color: 0xffc58a, width: 2.5, opacity: 1 },
  ahead: { color: 0xffffff, width: 1.5, opacity: 0.6, dash: [0.006, 0.006] },
};

/** Routes and tracks, each drawn out from its start when it first appears. */
export function ways() {
  const group = new THREE.Group();
  const lines = new Map<string, { line: Line2; key: string; born: number; count: number }>();
  let shown = 1;

  function set(specs: WaySpec[], now: number) {
    const keep = new Set(specs.map((s) => s.id));
    for (const [id, { line }] of lines) if (!keep.has(id)) { group.remove(line); line.geometry.dispose(); line.material.dispose(); lines.delete(id); }
    for (const { id, path, look } of specs) {
      const key = look + path.length + path[0] + path[path.length - 1], old = lines.get(id);
      if (path.length < 2 || old?.key === key) continue;
      if (old) { group.remove(old.line); old.line.geometry.dispose(); old.line.material.dispose(); }
      const s = STYLE[look], geometry = new LineGeometry().setPositions(path.flatMap(([lat, lon, feet]) => onBall(lat, lon, lift(feet ?? 0) + 0.0012)));
      const material = new LineMaterial({ color: s.color, linewidth: s.width, transparent: true, opacity: s.opacity, depthWrite: false, dashed: !!s.dash, dashSize: s.dash?.[0], gapSize: s.dash?.[1] });
      const line = new Line2(geometry, material);
      line.computeLineDistances(); line.renderOrder = 7; line.frustumCulled = false; line.userData.opacity = s.opacity;
      group.add(line);
      // A track that grew by one point carries on. A new route starts from nothing.
      lines.set(id, { line, key, born: old && look === "flown" ? old.born : now, count: path.length - 1 });
    }
  }
  function frame(now: number, still: boolean, alpha: number) {
    shown = alpha;
    for (const { line, born, count } of lines.values()) {
      line.geometry.instanceCount = still ? count : Math.ceil(count * smooth(0, 1.6, now - born));
      line.material.opacity = line.userData.opacity * shown; line.visible = shown > 0.01;
    }
  }
  return { group, set, frame };
}
