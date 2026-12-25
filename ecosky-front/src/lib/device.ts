// "full" is a computer with a real graphics card, "light" a phone or an old machine, "off" no usable WebGL at all.
export type Level = "full" | "light" | "off";

export function judge(): Level {
  const asked = new URLSearchParams(location.search).get("3d");
  if (asked === "full" || asked === "light" || asked === "off") return asked;
  const gl = document.createElement("canvas").getContext("webgl2");
  if (!gl) return "off";
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const card = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  const small = Math.min(innerWidth, innerHeight) < 600;
  const old = /swiftshader|llvmpipe|softpipe|software|basic render|mali-(4|t|g3|g5[127]\b)|adreno \(tm\) [2-5]\d\d|powervr|videocore/i.test(card);
  return small || old || navigator.hardwareConcurrency <= 2 ? "light" : "full";
}

export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
