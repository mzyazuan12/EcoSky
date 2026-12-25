import * as THREE from "three";
import type { Level } from "@/lib/device";
import { clamp, damp, heading, offBall, onBall, sunAt, turn, type Vec } from "@/lib/math";
import { ground } from "./ground";
import { Planes, lift } from "./planes";
import { weather } from "./sky";
import { ways } from "./ways";

/** Where the camera is: above a place, how far off (in Earth radii), how far tipped over, and where that place sits on screen. */
export type Pose = { lat: number; lon: number; dist: number; tilt: number; x: number; y: number };
/** How strongly each layer shows, 0 to 1. */
export type Layers = { land: number; lines: number; planes: number; all: number; trails: number; danger: number; wind: number; storm: number; trail: number; warn: number; ways: number };
export type Anchor = { lat: number; lon: number; feet?: number; hex?: string };

export const HOME: Pose = { lat: 30, lon: -20, dist: 2.6, tilt: 0, x: 0, y: 0 };
export const LIVE_LAYERS: Layers = { land: 1, lines: 1, planes: 1, all: 1, trails: 0, danger: 0, wind: 0, storm: 0, trail: 0, warn: 0, ways: 1 };
const FOV = 38, NEAREST = 0.03, FARTHEST = 4.2;

export class World {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(FOV, 1, 0.002, 20);
  renderer: THREE.WebGLRenderer;
  planes: Planes;
  sky: ReturnType<typeof weather>;
  ways = ways();
  pose: Pose = { ...HOME };
  aim: Pose = { ...HOME };
  layers: Layers = { ...LIVE_LAYERS };
  hover: string | null = null;

  /** Works out the view for each frame while the page's scroll is in charge. */
  private steer: ((now: number) => { pose: Pose; layers: Layers }) | null = null;
  /** Told what was clicked while the visitor is in charge. */
  private onPick: ((hex: string | null) => void) | null = null;
  private follow: string | null = null;
  private get free() { return this.onPick !== null; }

  private ground: ReturnType<typeof ground>;
  private sun = { value: new THREE.Vector3(1, 0, 0) };
  private px = { value: 1000 };
  private labels = new Map<HTMLElement, Anchor>();
  private dpr: number;
  private last = 0;
  private stop = new AbortController();
  private spin = { lat: 0, lon: 0 };
  private over: { x: number; y: number } | null = null;

  constructor(private canvas: HTMLCanvasElement, public level: Level, private still: boolean) {
    const full = level === "full";
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.setClearColor(0, 1);
    this.dpr = Math.min(devicePixelRatio, full ? 2 : 1.5);
    this.ground = ground(full ? 1 : 3, this.sun, this.px);
    this.planes = new Planes(this.px);
    this.sky = weather(full ? 5200 : 1800, this.px);
    this.scene.add(this.ground.group, this.sky.group, this.planes.points, this.ways.group);
    this.resize();
    addEventListener("resize", () => this.resize(), { signal: this.stop.signal });
    this.controls();
    this.renderer.setAnimationLoop((t) => this.frame(t / 1000));
  }
  load() { return this.ground.load(); }
  now() { return this.last; }

  /** Let the page's scroll steer. Returns how to stop. */
  ride(steer: NonNullable<World["steer"]>) { this.steer = steer; return () => { this.steer = null; }; }
  /** Let the visitor turn, zoom and click. Returns how to stop. */
  handOver(onPick: NonNullable<World["onPick"]>) {
    this.onPick = onPick;
    return () => { this.onPick = null; this.follow = null; this.canvas.style.cursor = ""; this.planes.only(null); this.ways.set([], this.last); };
  }
  aimAt(part: Partial<Pose>) { this.follow = null; Object.assign(this.aim, part); }
  show(part: Partial<Layers>) { this.layers = { ...LIVE_LAYERS, ...part }; }
  /** Keep the camera over one aircraft, coming closer if it is far away. */
  chase(hex: string) { this.follow = hex; this.aim.dist = Math.min(this.aim.dist, 0.5); }
  letGo() { this.follow = null; }
  dispose() { this.stop.abort(); this.renderer.setAnimationLoop(null); this.renderer.dispose(); }

  resize() {
    const w = innerWidth, h = innerHeight;
    // A wall-sized screen gets as many pixels as a good laptop, not four times as many.
    this.renderer.setPixelRatio(Math.min(this.dpr, Math.sqrt(8e6 / (w * h)))); this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.px.value = (h * this.renderer.getPixelRatio()) / (2 * Math.tan((FOV * Math.PI) / 360));
  }

  /** Keep an element of the page on top of a place or an aircraft. Returns how to let go of it. */
  pin(el: HTMLElement, to: Anchor) { this.labels.set(el, to); return () => { this.labels.delete(el); }; }

  private place(pose: Pose) {
    const c = this.camera, n = onBall(pose.lat, pose.lon), north = heading(pose.lat, pose.lon, 0), t = (pose.tilt * Math.PI) / 180;
    const back = n.map((x, i) => x * Math.cos(t) - north[i] * Math.sin(t)) as Vec;
    c.position.set(n[0] + back[0] * pose.dist, n[1] + back[1] * pose.dist, n[2] + back[2] * pose.dist);
    c.up.set(...(north.map((x, i) => x * Math.cos(t) + n[i] * Math.sin(t)) as Vec)); c.lookAt(...n);
    c.near = Math.max(0.002, pose.dist * 0.1); c.far = pose.dist + 3; c.updateProjectionMatrix();
    c.projectionMatrix.elements[8] = -pose.x; c.projectionMatrix.elements[9] = -pose.y; c.projectionMatrixInverse.copy(c.projectionMatrix).invert(); c.updateMatrixWorld();
  }

  /** The place under a point of the screen, or null when that is the sky. */
  under(x: number, y: number): [number, number] | null {
    const ray = new THREE.Raycaster(); ray.setFromCamera(new THREE.Vector2((x / innerWidth) * 2 - 1, 1 - (y / innerHeight) * 2), this.camera);
    const hit = ray.ray.intersectSphere(new THREE.Sphere(new THREE.Vector3(), 1), new THREE.Vector3());
    return hit && offBall(hit.toArray() as Vec);
  }

  zoom(by: number, x = innerWidth / 2, y = innerHeight / 2) {
    const a = this.aim, dist = clamp(a.dist * by, NEAREST, FARTHEST), at = this.follow ? null : this.under(x, y), k = 1 - dist / a.dist;
    // Hold on to the place under the pointer.
    if (at && by < 1) { a.lat = clamp(a.lat + (at[0] - a.lat) * k, -84, 84); a.lon += turn(a.lon, at[1]) * k; }
    a.dist = dist;
  }
  nudge(dx: number, dy: number) {
    const a = this.aim, deg = Math.min(0.32, ((a.dist * 2 * Math.tan((FOV * Math.PI) / 360)) / innerHeight) * 57.3);
    a.lon -= (dx * deg) / Math.max(0.2, Math.cos((a.lat * Math.PI) / 180)); a.lat = clamp(a.lat + dy * deg, -84, 84);
    this.follow = null;
  }

  private controls() {
    const el = this.canvas, signal = this.stop.signal, down = new Map<number, { x: number; y: number }>();
    let moved = 0, gap = 0;
    const spread = () => { const [a, b] = [...down.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    el.addEventListener("pointerdown", (e) => { if (!this.free) return; el.setPointerCapture(e.pointerId); down.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (down.size === 1) moved = 0; this.spin = { lat: 0, lon: 0 }; if (down.size === 2) gap = spread(); }, { signal });
    el.addEventListener("pointermove", (e) => {
      this.over = e.pointerType === "mouse" ? { x: e.clientX, y: e.clientY } : null;
      const p = down.get(e.pointerId); if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY; moved += Math.hypot(dx, dy);
      if (down.size === 2) { const g = spread(); if (gap > 0 && g > 0) this.zoom(gap / g, innerWidth / 2, innerHeight / 2); gap = g; }
      else if (moved > 4) { const { lat, lon } = this.aim; this.nudge(dx, dy); this.spin = { lat: this.aim.lat - lat, lon: this.aim.lon - lon }; }
    }, { signal });
    const up = (e: PointerEvent) => {
      if (!down.delete(e.pointerId)) return;
      if (moved > 4 || down.size) return;
      const i = this.planes.pick(e.clientX, e.clientY, this.camera, innerWidth, innerHeight, e.pointerType === "mouse" ? 14 : 26);
      this.onPick?.(i < 0 ? null : this.planes.hex[i]);
    };
    el.addEventListener("pointerup", up, { signal }); el.addEventListener("pointercancel", (e) => down.delete(e.pointerId), { signal });
    el.addEventListener("pointerleave", () => { this.over = null; }, { signal });
    el.addEventListener("wheel", (e) => { if (!this.free) return; e.preventDefault(); this.zoom(Math.exp(clamp(e.deltaY * (e.deltaMode ? 20 : 1), -120, 120) * (e.ctrlKey ? 0.008 : 0.0022)), e.clientX, e.clientY); }, { signal, passive: false });
    this.held = () => down.size > 0;
  }
  private held = () => false;

  private slow = { list: [] as number[], left: 3, rest: 0 };
  /** When frames keep arriving late, draw fewer pixels. */
  private watch(ms: number) {
    const s = this.slow; if (ms > 250 || !s.left || document.hidden || s.rest-- > 0) return;
    s.list.push(ms); if (s.list.length < 90) return;
    const middle = s.list.sort((a, b) => a - b)[45]; s.list = [];
    if (middle > 24) { s.left--; s.rest = 30; this.dpr *= 0.75; this.resize(); }
  }

  private frame(now: number) {
    const gap = now - this.last, dt = Math.min(0.1, gap); this.last = now; this.watch(gap * 1000);
    if (this.steer) ({ pose: this.aim, layers: this.layers } = this.steer(now));
    const a = this.aim, p = this.pose;
    if (this.follow) { const i = this.planes.index.get(this.follow), w = i === undefined ? null : this.planes.where(i); if (w) [a.lat, a.lon] = offBall(w.p); }
    else if (this.free && !this.held() && !this.still) { a.lat = clamp(a.lat + this.spin.lat, -84, 84); a.lon += this.spin.lon; const k = Math.exp(-4 * dt); this.spin.lat *= k; this.spin.lon *= k; }
    const k = this.still ? 1e3 : this.free ? 9 : 5;
    p.lat = damp(p.lat, a.lat, k, dt); p.lon += turn(p.lon, a.lon) * (1 - Math.exp(-k * dt)); p.dist = Math.exp(damp(Math.log(p.dist), Math.log(a.dist), k, dt));
    p.tilt = damp(p.tilt, a.tilt, k, dt); p.x = damp(p.x, a.x, k, dt); p.y = damp(p.y, a.y, k, dt);
    this.place(p);

    const l = this.layers, u = this.sky.uniforms, g = this.ground.uniforms, q = this.planes.uniforms, ease = (v: { value: number }, to: number) => { v.value = this.still ? to : damp(v.value, to, 6, dt); };
    ease(u.uWind, l.wind); ease(u.uStorm, l.storm); ease(u.uTrail, l.trail); ease(u.uWarn, l.warn); ease(g.uLand, l.land); ease(g.uLines, l.lines); ease(q.uAlpha, l.planes); ease(this.fade, l.ways);
    q.uLight.value.lerp(new THREE.Vector3(l.all, l.trails, l.danger), this.still ? 1 : 1 - Math.exp(-6 * dt));
    if (!this.still) u.uTime.value = now;
    this.sun.value.set(...onBall(...sunAt(Date.now())));
    // Seen from far off the lights would run together, so they shrink a little less than the distance says.
    q.uSize.value = Math.pow(clamp(p.dist, 0.05, 3), 0.35) * (this.level === "light" ? 1.15 : 1);
    this.planes.frame(); this.sky.frame(); this.ways.frame(now, this.still, this.fade.value);
    this.renderer.render(this.scene, this.camera);
    this.tags();
    if (this.free && this.over && !this.held()) { const i = this.planes.pick(this.over.x, this.over.y, this.camera, innerWidth, innerHeight, 12); this.hover = i < 0 ? null : this.planes.hex[i]; this.canvas.style.cursor = this.hover ? "pointer" : "grab"; }
    else this.hover = null;
  }
  private fade = { value: 1 };

  private tags() {
    const v = new THREE.Vector3(), eye = this.camera.position;
    for (const [el, a] of this.labels) {
      let p: Vec, feet = a.feet ?? 0;
      if (a.hex) { const i = this.planes.index.get(a.hex), w = i === undefined ? null : this.planes.where(i); if (w) { p = w.p; feet = w.feet; } else p = onBall(a.lat, a.lon); }
      else p = onBall(a.lat, a.lon);
      const front = p[0] * (eye.x - p[0]) + p[1] * (eye.y - p[1]) + p[2] * (eye.z - p[2]) > 0;
      v.set(...p).multiplyScalar(lift(feet)).project(this.camera);
      el.style.transform = `translate3d(${(((v.x + 1) / 2) * innerWidth).toFixed(1)}px,${(((1 - v.y) / 2) * innerHeight).toFixed(1)}px,0)`;
      el.classList.toggle("flip", ((v.x + 1) / 2) * innerWidth + el.offsetWidth > innerWidth - 8);
      el.style.visibility = front && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05 ? "visible" : "hidden";
    }
  }
}
