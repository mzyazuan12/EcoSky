import * as THREE from "three";
import type { Flights, Near } from "@/lib/api";
import { EARTH_KM, clamp, heading, onBall, type Vec } from "@/lib/math";

/** Heights are drawn six times too tall, or a jet would sit flat on the map. */
export const lift = (feet: number) => 1 + (feet * 0.0003048 * 6) / EARTH_KM;
const ROOM = 20000, BLEND_S = 1.6, KNOT_KMS = 0.000514444;

/** Every aircraft in the air. The graphics card moves each one along its course from its last report. */
export class Planes {
  count = 0;
  hex: string[] = [];
  index = new Map<string, number>();
  points: THREE.Points;
  uniforms = {
    uNow: { value: 0 }, uPx: { value: 1000 }, uBlend: { value: 1 }, uSize: { value: 1 }, uAlpha: { value: 1 },
    uLight: { value: new THREE.Vector3(1, 0, 0) }, // how bright: all, those leaving trails, those in bad weather
  };
  private at = new Float32Array(ROOM * 3);
  private from = new Float32Array(ROOM * 3);
  private way = new Float32Array(ROOM * 3);
  private move = new Float32Array(ROOM * 4); // radians a second, time of report, feet, feet a second
  private look = new Float32Array(ROOM * 4); // fuel 0 to 1 or -1, trail, bad weather, shown
  private geometry = new THREE.BufferGeometry();
  private epoch = Date.now() / 1000;
  private blendFrom = -10;
  private show: ((i: number) => boolean) | null = null;

  constructor(px: { value: number }) {
    this.uniforms.uPx = px;
    const add = (name: string, array: Float32Array, size: number) => this.geometry.setAttribute(name, new THREE.BufferAttribute(array, size).setUsage(THREE.DynamicDrawUsage));
    add("position", this.at, 3); add("aFrom", this.from, 3); add("aWay", this.way, 3); add("aMove", this.move, 4); add("aLook", this.look, 4);
    this.geometry.setDrawRange(0, 0);
    this.points = new THREE.Points(this.geometry, new THREE.ShaderMaterial({
      uniforms: this.uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aFrom, aWay; attribute vec4 aMove, aLook;
        uniform float uNow, uPx, uBlend, uSize; uniform vec3 uLight;
        varying vec4 vC; varying vec2 vTurn; varying float vS;
        void main(){
          float dt = max(0., uNow - aMove.y), a = aMove.x * dt, feet = clamp(aMove.z + aMove.w * min(dt, 900.), 0., 45000.);
          vec3 p = position * cos(a) + aWay * sin(a), d = aWay * cos(a) - position * sin(a);
          float known = step(.5, length(aFrom)); p = normalize(mix(p, mix(p, aFrom, known), 1. - uBlend));
          float r = 1. + feet * ${((0.0003048 * 6) / EARTH_KM).toExponential(6)};
          vec4 m = modelViewMatrix * vec4(p * r, 1.); gl_Position = projectionMatrix * m;
          vec4 q = projectionMatrix * modelViewMatrix * vec4((p + d * .002) * r, 1.);
          vec2 t = (q.xy / q.w - gl_Position.xy / gl_Position.w) * vec2(projectionMatrix[1][1] / projectionMatrix[0][0], 1.);
          vTurn = length(t) > 1e-7 ? normalize(t) : vec2(0., 1.);
          float s = uSize * uPx * .0088 / -m.z; vS = clamp(s, 2.2, 34.); gl_PointSize = vS * 1.5;
          float f = max(aLook.x, 0.);
          vec3 c = f < .5 ? mix(vec3(.78, .28, .10), vec3(1., .58, .24), f * 2.) : mix(vec3(1., .58, .24), vec3(1., .93, .80), f * 2. - 1.);
          if (aLook.x < 0.) c = vec3(.46, .50, .58);
          float lit = max(uLight.x, max(uLight.y * aLook.y, uLight.z * aLook.z));
          if (aLook.y > .5) c = mix(c, vec3(.62, .88, 1.), uLight.y); if (aLook.z > .5) c = mix(c, vec3(.76, .62, 1.), uLight.z);
          float gone = step(aMove.z + aMove.w * min(dt, 900.), 0.);
          vC = vec4(c, (.52 + .48 * f) * max(lit, .1) * aLook.w * (1. - gone) * mix(uBlend, 1., known));
          if (vC.a < .004) gl_Position = vec4(9.);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uAlpha; varying vec4 vC; varying vec2 vTurn; varying float vS;
        // Is this spot between a leading and a trailing edge that sweep back from the middle?
        float wing(vec2 p, float span, float lead, float sweep, float chord, float taper, float e){
          float x = abs(p.x); return smoothstep(span + e, span - e, x) * smoothstep(e, -e, p.y - (lead - sweep * x)) * smoothstep(-e, e, p.y - (lead - chord - taper * x));
        }
        void main(){
          vec2 q = (gl_PointCoord - .5) * vec2(3., -3.); float d = length(q);
          float dot_ = smoothstep(1., .1, d) , shape = 0., near = smoothstep(8., 13., vS);
          if (near > 0.) {
            vec2 p = vec2(q.x * vTurn.y - q.y * vTurn.x, dot(q, vTurn)); float e = 1.6 / vS;
            vec2 body = vec2(p.x, p.y - clamp(p.y, -.86, .84));
            shape = max(smoothstep(.115 + e, .115 - e, length(body)), max(wing(p, .92, .3, .62, .36, .40, e), wing(p, .36, -.62, .6, .22, .36, e)));
            shape = max(shape, .16 * exp(-d * d * 2.2));
          }
          gl_FragColor = vec4(vC.rgb, vC.a * uAlpha * mix(dot_, shape, near));
        }`,
    }));
    this.points.frustumCulled = false; this.points.renderOrder = 6;
  }

  time() { return Date.now() / 1000 - this.epoch; }

  private write(i: number, lat: number, lon: number, feet: number, knots: number, course: number, fpm: number, at: number) {
    this.at.set(onBall(lat, lon), i * 3); this.way.set(heading(lat, lon, course), i * 3);
    this.move.set([(knots * KNOT_KMS) / EARTH_KM, at - this.epoch, feet, fpm / 60], i * 4);
  }
  private touch() { for (const a of Object.values(this.geometry.attributes)) (a as THREE.BufferAttribute).needsUpdate = true; this.geometry.setDrawRange(0, this.count); }

  /** Swap in a new report of the whole sky, sliding aircraft that were already shown. */
  set(f: Flights) {
    const now = this.time(), shown = new Map(this.hex.map((h, i) => [h, this.where(i, now)?.p]));
    this.count = Math.min(f.hex.length, ROOM); this.hex = f.hex.slice(0, this.count); this.index = new Map(this.hex.map((h, i) => [h, i]));
    for (let i = 0; i < this.count; i++) {
      this.write(i, f.lat[i], f.lon[i], f.alt_ft[i], f.speed_kt[i], f.track[i], f.climb_fpm[i], f.at);
      const fuel = f.fuel_kg_h[i];
      this.look.set([fuel === null ? -1 : clamp(Math.sqrt(fuel / 13000)), 0, 0, 1], i * 4);
      this.from.set(shown.get(f.hex[i]) ?? [0, 0, 0], i * 3);
    }
    for (const i of f.contrail) if (i < this.count) this.look[i * 4 + 1] = 1;
    for (const i of f.danger) if (i < this.count) this.look[i * 4 + 2] = 1;
    this.blendFrom = now; this.touch();
  }

  /** Fresher reports for some of them. */
  refresh(list: Near[]) {
    const now = this.time();
    this.from.fill(0);
    for (let i = 0; i < this.count; i++) { const w = this.where(i, now); if (w) this.from.set(w.p, i * 3); }
    for (const a of list) {
      let i = this.index.get(a.hex);
      if (i === undefined) {
        if (this.count >= ROOM) continue;
        i = this.count++; this.hex.push(a.hex); this.index.set(a.hex, i); this.look.set([-1, 0, 0, this.shown(i)], i * 4); this.from.set([0, 0, 0], i * 3);
      }
      this.write(i, a.lat, a.lon, a.alt_ft, a.speed_kt, a.track, a.climb_fpm, a.at);
    }
    this.blendFrom = now; this.touch();
  }

  private shown(i: number) { return !this.show || this.show(i) ? 1 : 0.07; }

  /** Show only these, or everything. */
  only(show: ((i: number) => boolean) | null) {
    this.show = show;
    for (let i = 0; i < this.count; i++) this.look[i * 4 + 3] = this.shown(i);
    this.geometry.attributes.aLook.needsUpdate = true;
  }

  /** Where one aircraft is by now, worked out as the graphics card does it. */
  where(i: number, now = this.time()): { p: Vec; way: Vec; feet: number } | null {
    const j = i * 3, k = i * 4, dt = Math.max(0, now - this.move[k + 1]), a = this.move[k] * dt, c = Math.cos(a), s = Math.sin(a);
    const feet = this.move[k + 2] + this.move[k + 3] * Math.min(dt, 900);
    if (feet <= 0) return null;
    const p: Vec = [0, 0, 0], way: Vec = [0, 0, 0];
    for (let n = 0; n < 3; n++) { p[n] = this.at[j + n] * c + this.way[j + n] * s; way[n] = this.way[j + n] * c - this.at[j + n] * s; }
    return { p, way, feet: Math.min(feet, 45000) };
  }

  /** The aircraft under a point of the screen, if one is close enough. */
  pick(x: number, y: number, camera: THREE.Camera, width: number, height: number, reach: number) {
    const now = this.time(), v = new THREE.Vector3(), eye = camera.position;
    let best = -1, near = reach;
    for (let i = 0; i < this.count; i++) {
      if (this.look[i * 4 + 3] < 0.5) continue;
      const w = this.where(i, now); if (!w) continue;
      // Behind the horizon: the ground at its feet faces away from us.
      if (w.p[0] * (eye.x - w.p[0]) + w.p[1] * (eye.y - w.p[1]) + w.p[2] * (eye.z - w.p[2]) < 0) continue;
      v.set(...w.p).multiplyScalar(lift(w.feet)).project(camera);
      const d = Math.hypot(((v.x + 1) / 2) * width - x, ((1 - v.y) / 2) * height - y);
      if (d < near) { near = d; best = i; }
    }
    return best;
  }

  frame() { const now = this.time(); this.uniforms.uNow.value = now; const t = clamp((now - this.blendFrom) / BLEND_S); this.uniforms.uBlend.value = t * t * (3 - 2 * t); }
}
