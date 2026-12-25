import * as THREE from "three";
import { onBall } from "@/lib/math";

const SPOTS = 220_000; // the same number is in scripts/make-map.mjs
const night = /* glsl */ `float day(vec3 p){ return smoothstep(-.12, .22, dot(normalize(p), uSun)); }`;

/** The planet: a black ball, land as an even spread of dots, and coasts and borders as hairlines. */
export function ground(stride: number, sun: { value: THREE.Vector3 }, px: { value: number }) {
  const group = new THREE.Group();
  const shared = { uSun: sun, uPx: px, uLand: { value: 1 }, uLines: { value: 1 } };

  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.9985, 128, 80), new THREE.ShaderMaterial({
    uniforms: shared,
    vertexShader: `varying vec3 vP, vV; void main(){ vP = position; vec4 w = modelMatrix * vec4(position, 1.); vV = cameraPosition - w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `varying vec3 vP, vV; uniform vec3 uSun; ${night}
      void main(){ float edge = pow(1. - max(dot(normalize(vP), normalize(vV)), 0.), 3.); gl_FragColor = vec4(vec3(.30, .42, .62) * edge * (.10 + .5 * day(vP)), 1.); }`,
  }));
  // Air seen edge on, brighter where the sun is up.
  const air = new THREE.Mesh(new THREE.SphereGeometry(1.06, 96, 64), new THREE.ShaderMaterial({
    uniforms: shared, transparent: true, depthWrite: false, side: THREE.BackSide, blending: THREE.AdditiveBlending,
    vertexShader: `varying vec3 vP, vV; void main(){ vP = position; vec4 w = modelMatrix * vec4(position, 1.); vV = cameraPosition - w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `varying vec3 vP, vV; uniform vec3 uSun; ${night}
      void main(){ float e = max(-dot(normalize(vP), normalize(vV)), 0.); gl_FragColor = vec4(vec3(.26, .42, .72) * pow(e * 2.6, 4.) * .22 * (.12 + day(vP)), 1.); }`,
  }));
  group.add(ball, air);

  async function load() {
    const [land, borders] = await Promise.all(["/land.bin", "/borders.bin"].map(async (f) => (await fetch(f)).arrayBuffer()));
    const bits = new Uint8Array(land), dots: number[] = [];
    for (let i = 0; i < SPOTS; i += stride) if ((bits[i >> 3] >> (i & 7)) & 1)
      dots.push(...onBall((Math.asin(1 - (2 * (i + 0.5)) / SPOTS) * 180) / Math.PI, (i * 180 * (3 - Math.sqrt(5))) % 360));
    const land3d = new THREE.Points(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(dots, 3)), new THREE.ShaderMaterial({
      uniforms: shared, transparent: true, depthWrite: false,
      vertexShader: `uniform vec3 uSun; uniform float uPx, uLand; varying float vA; ${night}
        void main(){ vec4 m = modelViewMatrix * vec4(position, 1.); float face = dot(normalize(normalMatrix * position), normalize(-m.xyz));
          float s = uPx * .0019 / -m.z; gl_PointSize = clamp(s, 1.2, 4.); vA = min(1., s / 1.2) * smoothstep(0., .35, face) * mix(.34, .62, day(position)) * uLand; gl_Position = projectionMatrix * m; }`,
      fragmentShader: `varying float vA; void main(){ float d = length(gl_PointCoord - .5) * 2.; if (d > 1.) discard; gl_FragColor = vec4(vec3(.80, .86, 1.), vA * (1. - d * .4)); }`,
    }));
    const flat = new Int16Array(borders), ends: number[] = [];
    for (let i = 0; i < flat.length; i += 1 + flat[i] * 2) for (let k = 1; k < flat[i]; k++)
      ends.push(...onBall(flat[i + k * 2] / 182, flat[i + k * 2 - 1] / 182), ...onBall(flat[i + k * 2 + 2] / 182, flat[i + k * 2 + 1] / 182));
    const lines = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(ends, 3)), new THREE.ShaderMaterial({
      uniforms: shared, transparent: true, depthWrite: false,
      vertexShader: `uniform vec3 uSun; uniform float uLines; varying float vA; ${night}
        void main(){ vec4 m = modelViewMatrix * vec4(position, 1.); vA = smoothstep(.0, .4, dot(normalize(normalMatrix * position), normalize(-m.xyz))) * mix(.26, .36, day(position)) * uLines; gl_Position = projectionMatrix * m; }`,
      fragmentShader: `varying float vA; void main(){ gl_FragColor = vec4(vec3(.72, .8, .95), vA); }`,
    }));
    land3d.renderOrder = 1; lines.renderOrder = 1;
    group.add(land3d, lines);
  }
  return { group, load, uniforms: shared };
}
