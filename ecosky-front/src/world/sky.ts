import * as THREE from "three";
import type { Sky, Warning } from "@/lib/api";
import { greatCircle, heading, onBall, offBall, type Vec } from "@/lib/math";
import { lift } from "./planes";

const fade = `float face(vec3 p){ vec4 m = modelViewMatrix * vec4(p, 1.); return smoothstep(-.02, .3, dot(normalize(normalMatrix * p), normalize(-m.xyz))); }`;
function dice(seed: number) { return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** The wind at a place, read between the grid's points. */
export function windAt(sky: Sky, lat: number, lon: number): [number, number] {
  const y = Math.min(sky.rows - 1.001, Math.max(0, (90 - lat) / 2)), x = (((lon % 360) + 360) % 360) / 2;
  const y0 = Math.floor(y), x0 = Math.floor(x) % sky.columns, x1 = (x0 + 1) % sky.columns, fy = y - y0, fx = x - Math.floor(x);
  const mix = (g: number[]) => { const at = (r: number, c: number) => g[r * sky.columns + c]; return (at(y0, x0) * (1 - fx) + at(y0, x1) * fx) * (1 - fy) + (at(y0 + 1, x0) * (1 - fx) + at(y0 + 1, x1) * fx) * fy; };
  return [mix(sky.u), mix(sky.v)];
}

/** Wind, storms, trail-forming air and warnings, each with its own brightness. */
export function weather(streams: number, px: { value: number }) {
  const group = new THREE.Group();
  const uniforms = { uTime: { value: 0 }, uWind: { value: 0 }, uStorm: { value: 0 }, uTrail: { value: 0 }, uWarn: { value: 0 }, uPx: px };
  const parts = new Map<string, THREE.Object3D>();
  const put = (name: string, o: THREE.Object3D, order: number) => {
    const old = parts.get(name) as THREE.LineSegments | undefined;
    if (old) { group.remove(old); old.geometry.dispose(); (old.material as THREE.Material).dispose(); }
    o.renderOrder = order; o.frustumCulled = false; parts.set(name, o); group.add(o);
  };
  const shader = (vertexShader: string, fragmentShader: string) => new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });

  function setSky(sky: Sky) {
    // Follow the wind from random places. A bright stretch then runs along each line at the wind's own relative speed.
    const roll = dice(7), at: number[] = [], info: number[] = [], STEPS = 40;
    for (let s = 0; s < streams; s++) {
      let lat = (Math.asin(roll() * 2 - 1) * 180) / Math.PI, lon = roll() * 360;
      const start = roll(); let prev: Vec | null = null, last = 0;
      for (let k = 0; k <= STEPS; k++) {
        const [u, v] = windAt(sky, lat, lon), speed = Math.hypot(u, v), p = onBall(lat, lon, lift(34000));
        if (prev) { at.push(...prev, ...p); info.push((k - 1) / STEPS, start, last, k / STEPS, start, speed); }
        prev = p; last = speed;
        const way = heading(lat, lon, (Math.atan2(u, v) * 180) / Math.PI), q = onBall(lat, lon), step = speed * 0.00016;
        [lat, lon] = offBall([q[0] + way[0] * step, q[1] + way[1] * step, q[2] + way[2] * step]);
      }
    }
    const wind = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(at, 3)).setAttribute("aInfo", new THREE.Float32BufferAttribute(info, 3)), shader(
      `attribute vec3 aInfo; uniform float uWind; varying vec3 vI; varying float vA; ${fade} void main(){ vI = aInfo; vA = uWind * face(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
      `uniform float uTime; varying vec3 vI; varying float vA; void main(){ float d = fract(uTime * .11 + vI.y - vI.x * .5); float tail = exp(-d * 7.); float fast = smoothstep(8., 70., vI.z);
        float ends = smoothstep(0., .12, vI.x) * smoothstep(1., .88, vI.x); gl_FragColor = vec4(mix(vec3(.45, .58, .85), vec3(.95, .98, 1.), fast), vA * ends * (.05 + tail) * (.06 + fast)); }`));
    put("wind", wind, 4);

    // A storm cell fills one square of the forecast grid, so its strands are scattered over that square, up to the cloud's top.
    const rods: number[] = [], beat: number[] = [], caps: number[] = [], rnd = dice(3);
    for (const [lat, lon, top] of sky.storms) for (let k = 0; k < 14; k++) {
      const a = lat + rnd() - 0.5, b = lon + (rnd() - 0.5), seed = rnd();
      rods.push(...onBall(a, b, 1), ...onBall(a, b, lift(top * (0.55 + 0.45 * rnd())))); beat.push(0, seed, 1, seed);
    }
    for (const [lat, lon, top] of sky.storms) caps.push(...onBall(lat, lon, lift(top * 0.8)));
    put("cap", new THREE.Points(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(caps, 3)), shader(
      `uniform float uStorm, uPx, uTime; varying float vA; ${fade} void main(){ vec4 m = modelViewMatrix * vec4(position, 1.); float s = fract(dot(position, vec3(127.1, 311.7, 74.7)));
        float flash = step(.8, fract(sin(floor(uTime * 9.) * 12.9 + s * 78.2) * 43758.5)) * step(.88, fract(uTime * (.12 + s * .2) + s * 7.));
        vA = uStorm * (.3 + .7 * face(position)) * (.2 + .8 * flash); gl_PointSize = clamp(uPx * .055 / -m.z, 4., 140.); gl_Position = projectionMatrix * m; }`,
      `varying float vA; void main(){ float d = length(gl_PointCoord - .5) * 2.; gl_FragColor = vec4(vec3(.52, .36, 1.), vA * pow(max(0., 1. - d), 2.)); }`)), 5);
    put("storm", new THREE.LineSegments(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(rods, 3)).setAttribute("aBeat", new THREE.Float32BufferAttribute(beat, 2)), shader(
      `attribute vec2 aBeat; uniform float uStorm; varying vec2 vB; varying float vA; ${fade} void main(){ vB = aBeat; vA = uStorm * (.25 + .75 * face(position)); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
      `uniform float uTime; varying vec2 vB; varying float vA; void main(){ float t = uTime * (.25 + vB.y * .3) + vB.y * 31.; float flash = step(.93, fract(sin(floor(t * 9.) * 12.9 + vB.y * 78.2) * 43758.5)) * step(.86, fract(t));
        gl_FragColor = vec4(mix(vec3(.55, .38, 1.), vec3(.95, .92, 1.), flash), vA * (.5 + .5 * vB.x + flash)); }`)), 5);

    const damp: number[] = [];
    for (let r = 0; r < sky.rows; r++) for (let c = 0; c < sky.columns; c++) if (sky.contrail[r * sky.columns + c]) {
      const lat = 90 - r * 2, n = Math.round(9 * Math.cos((lat * Math.PI) / 180));
      for (let k = 0; k < n; k++) damp.push(...onBall(lat + (rnd() - 0.5) * 2, c * 2 + (rnd() - 0.5) * 2, lift(34000)));
    }
    put("trail", new THREE.Points(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(damp, 3)), shader(
      `uniform float uTrail, uPx; varying float vA; ${fade} void main(){ vec4 m = modelViewMatrix * vec4(position, 1.); vA = uTrail * face(position); gl_PointSize = clamp(uPx * .034 / -m.z, 6., 64.); gl_Position = projectionMatrix * m; }`,
      `varying float vA; void main(){ float d = length(gl_PointCoord - .5) * 2.; gl_FragColor = vec4(vec3(.50, .80, 1.), vA * smoothstep(1., 0., d) * .085); }`)), 3);
  }

  function setWarnings(list: Warning[]) {
    const ends: number[] = [];
    for (const w of list) w.area.forEach((a, i) => {
      const line = greatCircle(a, w.area[(i + 1) % w.area.length], 120);
      for (let k = 1; k < line.length; k++) ends.push(...onBall(...line[k - 1], 1.004), ...onBall(...line[k], 1.004));
    });
    put("warn", new THREE.LineSegments(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(ends, 3)), shader(
      `uniform float uWarn; varying float vA; ${fade} void main(){ vA = uWarn * face(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
      `varying float vA; void main(){ gl_FragColor = vec4(vec3(.76, .62, 1.), vA * .8); }`)), 5);
  }
  return { group, uniforms, setSky, setWarnings, frame() {
    for (const [name, u] of [["wind", uniforms.uWind], ["storm", uniforms.uStorm], ["cap", uniforms.uStorm], ["trail", uniforms.uTrail], ["warn", uniforms.uWarn]] as const) { const o = parts.get(name); if (o) o.visible = u.value > 0.004; }
  } };
}
