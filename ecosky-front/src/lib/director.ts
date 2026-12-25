import type { Vec } from "./math";

/** Turns scroll position into values. Each value is keyed as [section id, how far through it, numbers]
 *  and read back by a monotone cubic, so a hold really holds and nothing overshoots. */
export type Key = [section: string, through: number, values: number[]];

export class Director {
  private sections = new Map<string, { top: number; length: number }>();
  measure(root: HTMLElement) {
    this.sections.clear();
    for (const el of root.querySelectorAll<HTMLElement>("[data-chapter]")) {
      const r = el.getBoundingClientRect(), pinned = el.classList.contains("ch");
      this.sections.set(el.dataset.chapter!, { top: r.top + scrollY, length: Math.max(1, r.height - (pinned ? innerHeight : 0)) });
    }
  }
  /** How far the page has gone through a section, 0 to 1 while it is on screen. */
  through(id: string, y: number) { const s = this.sections.get(id); return s ? (y - s.top) / s.length : -1; }
  track(keys: Key[]) {
    const k = keys.map(([id, q, v]) => { const s = this.sections.get(id); return { x: s ? s.top + q * s.length : 0, v }; }).sort((a, b) => a.x - b.x);
    return curve(k.map((e) => e.x), k.map((e) => e.v));
  }
}

export function curve(x: number[], v: number[][]) {
  const last = x.length - 1, slope = (i: number, c: number) => (v[i + 1][c] - v[i][c]) / Math.max(1e-6, x[i + 1] - x[i]);
  const tangent = v.map((row, i) => row.map((_, c) => {
    if (i === 0 || i === last) return 0;
    const a = slope(i - 1, c), b = slope(i, c);
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  }));
  return (at: number): number[] => {
    if (at <= x[0]) return v[0];
    if (at >= x[last]) return v[last];
    let i = 0; while (at > x[i + 1]) i++;
    const h = Math.max(1e-6, x[i + 1] - x[i]), t = (at - x[i]) / h, t2 = t * t, t3 = t2 * t;
    const w: Vec = [2 * t3 - 3 * t2 + 1, (t3 - 2 * t2 + t) * h, (t3 - t2) * h];
    return v[i].map((p, c) => w[0] * p + w[1] * tangent[i][c] + (1 - w[0]) * v[i + 1][c] + w[2] * tangent[i + 1][c]);
  };
}
