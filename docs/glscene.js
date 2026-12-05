// F1Dash WebGL2 static scene: smooth lit terrain with engraved contours, draped
// map layers, extruded buildings planted in the ground, and the raised track
// with glowing edges, all depth-tested together. It renders into an offscreen
// canvas that TrackView blits into its 2D cache, so it only runs when the
// camera moves far enough to need a fresh cache. Falls back to the 2D path if
// WebGL2 is missing.

const COMMON = `
uniform vec2 uRyAxis;   // (sin yaw, cos yaw): world -> view depth axis
uniform vec2 uRyRange;  // ry range of the circuit (near .. far)
uniform vec4 uBounds;   // mapped area x0,y0,x1,y1
uniform vec3 uFog;
uniform vec3 uCenter;   // circuit centre xy, radius
float fogAmt(vec2 w) {
  float ry = dot(w, uRyAxis);
  float t = clamp((ry - uRyRange.x) / (uRyRange.y - uRyRange.x), -0.5, 1.6);
  float far = smoothstep(0.35, 1.25, t) * 0.5;        // far side recedes
  float r = length(w - uCenter.xy) / uCenter.z;
  float out_ = smoothstep(0.85, 1.9, r) * 0.55;         // periphery sinks into the dark
  return clamp(far + out_, 0.0, 0.85);
}
float edgeA(vec2 w) {
  float d = min(min(w.x - uBounds.x, uBounds.z - w.x), min(w.y - uBounds.y, uBounds.w - w.y));
  return smoothstep(0.0, 300.0, d);
}
`;

const VS_TERRAIN = `#version 300 es
uniform mat4 uM;
in vec3 aPos; in float aH; in vec3 aN; in float aCav;
out vec3 vW; out float vH; out vec3 vN; out float vCav;
void main() { vW = aPos; vH = aH; vN = aN; vCav = aCav; gl_Position = uM * vec4(aPos, 1.0); }`;

const FS_TERRAIN = `#version 300 es
precision highp float;
${COMMON}
uniform vec3 uLight; uniform vec4 uWorld; uniform float uHRange;
uniform sampler2D uOverlay; uniform sampler2D uAO; uniform sampler2D uWash;
in vec3 vW; in float vH; in vec3 vN; in float vCav;
out vec4 o;
void main() {
  vec3 n = normalize(vN);
  float ndl = dot(n, uLight);
  float wrap = pow(clamp(ndl * 0.75 + 0.25, 0.0, 1.0), 1.15);
  // quiet up-left key: flats stay dark, faces toward the key lift, backs drop
  vec3 col = mix(vec3(0.038, 0.042, 0.05), vec3(0.225, 0.23, 0.245), wrap);
  col *= clamp(1.0 - vCav, 0.45, 1.25);
  col *= 0.86 + 0.22 * clamp(vH / uHRange, 0.0, 1.0);
  // engraved contours (1 m, major every 5 m) + faint terracing between them
  float hv = vH;
  float fw = fwidth(hv);
  float slope = fw / max(fwidth(vW.x) + fwidth(vW.y), 1e-4);
  float vis = smoothstep(0.003, 0.02, slope);
  float dist = abs(fract(hv - 0.5) - 0.5) / max(fw, 1e-4);
  float line = 1.0 - smoothstep(0.0, 1.3, dist);
  float major = 1.0 - step(0.5, abs(mod(floor(hv + 0.5), 5.0)));
  col *= 0.93 + 0.12 * fract(hv) * vis;
  col += line * vis * mix(vec3(0.07), vec3(0.16, 0.165, 0.175), major);
  vec2 uv = (vW.xy - uWorld.xy) * uWorld.zw;
  vec4 ov = texture(uOverlay, uv);
  col = mix(col, ov.rgb, ov.a);
  col *= 1.0 - 0.7 * texture(uAO, uv).r;
  col += texture(uWash, uv).rgb * 0.45;
  col = mix(col, uFog, fogAmt(vW.xy));
  float a = edgeA(vW.xy);
  o = vec4(col * a, a);
}`;

const VS_BLD = `#version 300 es
uniform mat4 uM;
in vec3 aPos; in vec3 aN; in float aAbove; in float aFrac; in float aImp;
out vec3 vW; out vec3 vN; out float vAbove; out float vFrac; out float vImp;
void main() { vW = aPos; vN = aN; vAbove = aAbove; vFrac = aFrac; vImp = aImp; gl_Position = uM * vec4(aPos, 1.0); }`;

const FS_BLD = `#version 300 es
precision highp float;
${COMMON}
uniform vec3 uLight; uniform vec4 uWorld; uniform sampler2D uWash;
in vec3 vW; in vec3 vN; in float vAbove; in float vFrac; in float vImp;
out vec4 o;
void main() {
  vec3 n = normalize(vN);
  float lam = max(dot(n, uLight), 0.0);
  vec3 col;
  if (n.z > 0.5) {
    col = vec3(0.11, 0.115, 0.128) + lam * 0.07 + vImp * vec3(0.025, 0.026, 0.03);
  } else {
    col = mix(vec3(0.038, 0.041, 0.05), vec3(0.17, 0.175, 0.19), pow(lam, 1.05)) * (0.92 + 0.12 * vImp);
    col *= mix(0.3, 1.0, smoothstep(0.0, 14.0, vAbove));      // contact AO at the base
    col += smoothstep(0.965, 1.0, vFrac) * 0.035;               // crisp roof rim
  }
  vec2 uv = (vW.xy - uWorld.xy) * uWorld.zw;
  col += texture(uWash, uv).rgb * (n.z > 0.5 ? 0.03 : 0.12);
  col = mix(col, uFog, fogAmt(vW.xy));
  float a = edgeA(vW.xy);
  o = vec4(col * a, a);
}`;

const VS_FLAT = `#version 300 es
uniform mat4 uM;
in vec3 aPos; in vec3 aCol; in float aU;
out vec3 vW; out vec3 vCol; out float vU;
void main() { vW = aPos; vCol = aCol; vU = aU; gl_Position = uM * vec4(aPos, 1.0); }`;

// track surface / skirts / kerbs: colour per vertex; kerbs stripe by distance
const FS_FLAT = `#version 300 es
precision highp float;
${COMMON}
uniform float uKerb;
in vec3 vW; in vec3 vCol; in float vU;
out vec4 o;
void main() {
  vec3 col = vCol;
  if (uKerb > 0.5) col = mod(floor(vU / 3.5), 2.0) < 0.5 ? vec3(0.36, 0.05, 0.06) : vec3(0.36, 0.37, 0.4);
  col = mix(col, uFog, fogAmt(vW.xy) * 0.8);
  o = vec4(col, 1.0);
}`;

const VS_GLOW = `#version 300 es
uniform mat4 uM; uniform float uWidth;
in vec3 aPos; in vec2 aNrm; in float aSide; in vec3 aCol; in float aAlong; in float aIn; in float aBoost; in float aLim;
out vec3 vW; out float vSide; out vec3 vCol; out float vAlong; out float vIn; out float vBoost;
void main() {
  float w = min(uWidth * mix(1.0, 1.4, aBoost), max(aLim, 0.2));
  vec3 p = aPos + vec3(aNrm * aSide * w, 0.0);
  vW = p; vSide = aSide; vCol = aCol; vAlong = aAlong; vIn = aIn; vBoost = aBoost;
  gl_Position = uM * vec4(p, 1.0);
}`;

// Painterly neon: a soft bloom whose width and intensity drift along the
// track, brushed with streaks stretched in the direction of travel. The side
// facing the asphalt is damped so the centre of the track stays dark.
const FS_GLOW = `#version 300 es
precision highp float;
${COMMON}
uniform float uCore;
in vec3 vW; in float vSide; in vec3 vCol; in float vAlong; in float vIn; in float vBoost;
out vec4 o;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int k = 0; k < 4; k++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; }
  return s;
}
void main() {
  float s = vSide;
  float boost = vBoost;
  float inward = (s * vIn > 0.0) ? 1.0 : 0.0;
  float wv = 0.6 + 0.65 * fbm(vec2(vAlong / 85.0, 0.37)) + 0.28 * boost;
  float v = abs(s) / wv;
  float streak = fbm(vec2(vAlong / 16.0, s * 2.6 + 11.0));
  float flow = 0.7 + 0.6 * fbm(vec2(vAlong / 140.0, 4.1));
  float bloom = exp(-v * v * 4.0) * (0.3 + 0.7 * streak) * (0.62 + 0.38 * boost) * flow;
  float halo = exp(-v * v * mix(1.1, 0.7, boost)) * (0.13 + 0.12 * boost) * flow;
  // straights: inward side stays dim so the asphalt centre stays dark (two
  // strokes, not a centreline). Corners: the inner (boosted) stroke blooms
  // further in, so a tight S almost joins, like the photo.
  float damp = mix(1.0, mix(0.26, 0.78, boost), inward);
  float coreW = uCore * (0.75 + 0.6 * fbm(vec2(vAlong / 38.0, 2.3)) + 0.2 * boost);
  float core = 1.0 - smoothstep(coreW * 0.35, coreW, abs(s));
  vec3 col = vCol * (bloom + halo) * damp + mix(vCol, vec3(1.0), 0.28) * core * (0.7 + 0.45 * streak);
  col *= (1.0 + 0.4 * boost) * (1.0 - fogAmt(vW.xy) * 0.4);
  o = vec4(col, 0.0);
}`;

function compile(gl, vs, fs) {
  const mk = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, mk(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {};
  const nu = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < nu; i++) {
    const info = gl.getActiveUniform(p, i);
    u[info.name] = gl.getUniformLocation(p, info.name);
  }
  return { p, u };
}

/** interleaved float buffer + attribute layout -> VAO */
function makeVAO(gl, prog, data, layout, indices) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const vb = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vb);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  const stride = layout.reduce((a, [, n]) => a + n, 0) * 4;
  let off = 0;
  for (const [name, n] of layout) {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc >= 0) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride, off);
    }
    off += n * 4;
  }
  let count = data.length / (stride / 4);
  let type = 0;
  if (indices) {
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    count = indices.length;
    type = indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
  }
  gl.bindVertexArray(null);
  return { vao, count, type };
}

/** In-place separable box blur (3 passes ~ gaussian) of an opaque canvas.
 *  Done in JS because canvas `filter: blur()` can take seconds on software
 *  rasterisers (and isn't in every Safari). */
function blurCanvas(c, r) {
  if (r < 1) return;
  const g = c.getContext("2d");
  const w = c.width, h = c.height;
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  const ch = [new Float32Array(w * h), new Float32Array(w * h), new Float32Array(w * h)];
  for (let i = 0; i < w * h; i++) { ch[0][i] = d[i * 4]; ch[1][i] = d[i * 4 + 1]; ch[2][i] = d[i * 4 + 2]; }
  const tmp = new Float32Array(Math.max(w, h));
  const pass = (a, len, stride, count, cstride) => {
    for (let k = 0; k < count; k++) {
      const o = k * cstride;
      let s = 0;
      for (let i = -r; i <= r; i++) s += a[o + Math.max(0, Math.min(len - 1, i)) * stride];
      for (let i = 0; i < len; i++) {
        tmp[i] = s / (2 * r + 1);
        s += a[o + Math.min(len - 1, i + r + 1) * stride] - a[o + Math.max(0, i - r) * stride];
      }
      for (let i = 0; i < len; i++) a[o + i * stride] = tmp[i];
    }
  };
  for (const a of ch) for (let it = 0; it < 3; it++) { pass(a, w, 1, h, w); pass(a, h, w, w, 1); }
  for (let i = 0; i < w * h; i++) { d[i * 4] = ch[0][i]; d[i * 4 + 1] = ch[1][i]; d[i * 4 + 2] = ch[2][i]; d[i * 4 + 3] = 255; }
  g.putImageData(img, 0, 0);
}

function texFromCanvas(gl, c, mip) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  if (mip) {
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  } else gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  return t;
}

// --- geometry helpers ------------------------------------------------------
function area2(p) {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    a += p[i][0] * q[1] - q[0] * p[i][1];
  }
  return a;
}
function inTri(p, a, b, c) {
  const s = (u, v, w) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
  const d1 = s(a, b, p), d2 = s(b, c, p), d3 = s(c, a, p);
  return d1 >= 0 && d2 >= 0 && d3 >= 0;
}
/** ear clipping for a CCW simple polygon; returns index triples */
function earcut(p) {
  const idx = p.map((_, i) => i);
  const tris = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < 4000) {
    let cut = false;
    for (let k = 0; k < idx.length; k++) {
      const a = idx[(k - 1 + idx.length) % idx.length], b = idx[k], c = idx[(k + 1) % idx.length];
      const A = p[a], B = p[b], C = p[c];
      if ((B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]) <= 1e-9) continue;
      let blocked = false;
      for (const j of idx) {
        if (j === a || j === b || j === c) continue;
        if (inTri(p[j], A, B, C)) { blocked = true; break; }
      }
      if (blocked) continue;
      tris.push(a, b, c);
      idx.splice(k, 1);
      cut = true;
      break;
    }
    if (!cut) break;
  }
  if (idx.length >= 3) for (let k = 1; k < idx.length - 1; k++) tris.push(idx[0], idx[k], idx[k + 1]);
  return tris;
}
function inPoly(x, y, p) {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if ((p[i][1] > y) !== (p[j][1] > y) && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
  }
  return c;
}

/** Software GL (SwiftShader, llvmpipe) can't afford MSAA on a big cache. */
function softwareGL() {
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    if (!gl) return false;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const r = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return /swiftshader|llvmpipe|software/i.test(String(r));
  } catch {
    return false;
  }
}

export class GLScene {
  static create(tv) {
    try {
      const SOFTWARE_HINT = softwareGL();
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl2", { antialias: !SOFTWARE_HINT, premultipliedAlpha: true, preserveDrawingBuffer: true, alpha: true });
      if (!gl) return null;
      return new GLScene(canvas, gl, tv);
    } catch (e) {
      console.warn("F1Dash: WebGL scene unavailable, using 2D", e);
      return null;
    }
  }

  constructor(canvas, gl, tv) {
    this.canvas = canvas;
    this.gl = gl;
    this.tv = tv;
    const s = tv.scenery;
    this.bounds = s.bounds;
    this.pTerrain = compile(gl, VS_TERRAIN, FS_TERRAIN);
    this.pBld = compile(gl, VS_BLD, FS_BLD);
    this.pFlat = compile(gl, VS_FLAT, FS_FLAT);
    this.pGlow = compile(gl, VS_GLOW, FS_GLOW);
    this.buildTextures();
    this.buildTerrain();
    this.buildBuildings();
    this.buildTrack();
    this.buildRoads();
  }

  /** Roads and other circuits as thin raised strips that follow the ground. */
  buildRoads() {
    const gl = this.gl, tv = this.tv, s = tv.scenery;
    const v = [];
    const RISE = 1.1, SINK = 4; // exaggerated metres above / below the local ground
    const top = [[0.12, 0.125, 0.137], [0.13, 0.135, 0.147], [0.14, 0.145, 0.158], [0.15, 0.155, 0.168], [0.16, 0.165, 0.178]];
    const side = [0.04, 0.043, 0.05];
    const roadW = [3, 4.5, 6, 8, 11];
    const add = (pts, w, ctop) => {
      // densify every ~6 m so the strip follows the terrain along its whole length
      const d = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 6));
        for (let k = 0; k < n; k++) d.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
      }
      d.push(pts[pts.length - 1]);
      if (d.length < 2) return;
      const L = [], Rr = [], Z = [];
      for (let i = 0; i < d.length; i++) {
        const p0 = d[Math.max(0, i - 1)], p1 = d[Math.min(d.length - 1, i + 1)];
        let tx = p1[0] - p0[0], ty = p1[1] - p0[1];
        const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
        const nx = -ty * w / 2, ny = tx * w / 2;
        const l0 = [d[i][0] + nx, d[i][1] + ny], r0 = [d[i][0] - nx, d[i][1] - ny];
        // sit on the highest of centre/edges so the top never dips into the slope
        const zg = Math.max(tv.z(d[i][0], d[i][1]), tv.z(l0[0], l0[1]), tv.z(r0[0], r0[1]));
        L.push([...l0, Math.min(tv.z(l0[0], l0[1]), tv.z(r0[0], r0[1]))]);
        Rr.push(r0);
        Z.push(zg);
      }
      const q = (a, za, b, zb, c, zc, col) => v.push(a[0], a[1], za, ...col, 0, b[0], b[1], zb, ...col, 0, c[0], c[1], zc, ...col, 0);
      for (let i = 0; i < d.length - 1; i++) {
        const zt0 = Z[i] + RISE, zt1 = Z[i + 1] + RISE;
        const zb0 = L[i][2] - SINK, zb1 = L[i + 1][2] - SINK;
        const a = L[i], b = L[i + 1], c = Rr[i], e = Rr[i + 1];
        q(a, zt0, c, zt0, e, zt1, ctop); q(a, zt0, e, zt1, b, zt1, ctop);
        q(a, zt0, b, zt1, b, zb1, side); q(a, zt0, b, zb1, a, zb0, side);
        q(c, zt0, e, zt1, e, zb1, side); q(c, zt0, e, zb1, c, zb0, side);
      }
    };
    for (const r of s.roads || []) add(r.p, roadW[r.k] * 0.8, top[r.k]);
    for (const c of s.circuits || []) add(c, 8, [0.14, 0.145, 0.16]);
    this.roads = v.length ? makeVAO(gl, this.pFlat, new Float32Array(v), [["aPos", 3], ["aCol", 3], ["aU", 1]]) : null;
    this.roadVerts = v.length / 7;
  }

  // world-space rasters draped on the ground: map layers, contact AO, edge light
  buildTextures() {
    const gl = this.gl, tv = this.tv, s = tv.scenery;
    const [x0, y0, x1, y1] = this.bounds;
    const mk = (res) => {
      const c = document.createElement("canvas");
      c.width = Math.ceil((x1 - x0) / res);
      c.height = Math.ceil((y1 - y0) / res);
      const g = c.getContext("2d");
      g.setTransform(1 / res, 0, 0, 1 / res, -x0 / res, -y0 / res);
      g.lineJoin = "round";
      g.lineCap = "round";
      return [c, g];
    };
    const path = (g, pts, close) => {
      g.beginPath();
      pts.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
      if (close) g.closePath();
    };

    // overlay (1 m/px): woods, water, roads, other circuits, runoff apron
    const [oc, og] = mk(1.4);
    og.fillStyle = "rgba(0,0,0,0.28)";
    for (const w of s.woods || []) { path(og, w, true); og.fill(); }
    og.fillStyle = "rgba(20,40,64,0.85)";
    for (const w of s.water || []) { path(og, w, true); og.fill(); }
    // roads and other circuits are extruded geometry (buildRoads), not draped
    og.lineWidth = 36;
    og.strokeStyle = "rgba(38,41,48,0.85)";
    path(og, tv.track.outline, true); og.stroke();
    this.tOverlay = texFromCanvas(gl, oc, true);

    // contact AO (2 m/px): around building footprints and the track bed
    const [ac, ag] = mk(2);
    ag.fillStyle = "#000";
    ag.fillRect(x0, y0, x1 - x0, y1 - y0);
    ag.fillStyle = "rgba(255,255,255,0.75)";
    for (const b of s.buildings || []) {
      if (b.p.length < 3) continue;
      ag.lineWidth = 6;
      ag.strokeStyle = "rgba(255,255,255,0.55)";
      path(ag, b.p, true); ag.fill(); ag.stroke();
    }
    ag.lineWidth = 36;
    ag.strokeStyle = "rgba(255,255,255,0.55)";
    path(ag, tv.track.outline, true); ag.stroke();
    blurCanvas(ac, 2);
    this.tAO = texFromCanvas(gl, ac, false);

    // edge light wash (2 m/px): a curvature-clamped dilation of the ribbon,
    // filled in local edge colour and blurred so the falloff follows the track
    // instead of inverting into a blob at hairpins.
    const [wc, wg] = mk(2);
    wg.fillStyle = "#000";
    wg.fillRect(x0, y0, x1 - x0, y1 - y0);
    wg.lineJoin = "round";
    wg.lineCap = "round";
    const WL = tv.washLeft, WR = tv.washRight;
    const sp = tv.meshSpeed || tv.speed;
    const nW = WL?.length || 0;
    const fillWash = (g2, a) => {
      if (!WL || !WR || nW < 3) return;
      const BINS = 16;
      const bins = Array.from({ length: BINS }, () => []);
      for (let i = 0; i < nW; i++) bins[Math.min(BINS - 1, Math.floor(sp[i] * BINS))].push(i);
      g2.globalAlpha = a;
      for (let k = 0; k < BINS; k++) {
        if (!bins[k].length) continue;
        const c = tv.colorAtSpeed((k + 0.5) / BINS);
        g2.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
        g2.beginPath();
        for (const i of bins[k]) {
          const j = (i + 1) % nW;
          g2.moveTo(WL[i][0], WL[i][1]);
          g2.lineTo(WL[j][0], WL[j][1]);
          g2.lineTo(WR[j][0], WR[j][1]);
          g2.lineTo(WR[i][0], WR[i][1]);
          g2.closePath();
        }
        g2.fill();
      }
      g2.globalAlpha = 1;
    };
    fillWash(wg, 0.7);
    blurCanvas(wc, 6);
    const [nc, ng] = mk(2);
    ng.fillStyle = "#000";
    ng.fillRect(x0, y0, x1 - x0, y1 - y0);
    // tighter core: fill the asphalt ribbon itself so the light hugs the kerb
    const ML = tv.meshLeft || tv.left, MR = tv.meshRight || tv.right;
    if (ML && MR) {
      const nM = ML.length;
      const BINS = 16;
      const bins = Array.from({ length: BINS }, () => []);
      for (let i = 0; i < nM; i++) bins[Math.min(BINS - 1, Math.floor(sp[i] * BINS))].push(i);
      ng.globalAlpha = 0.85;
      for (let k = 0; k < BINS; k++) {
        if (!bins[k].length) continue;
        const c = tv.colorAtSpeed((k + 0.5) / BINS);
        ng.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
        ng.beginPath();
        for (const i of bins[k]) {
          const j = (i + 1) % nM;
          ng.moveTo(ML[i][0], ML[i][1]);
          ng.lineTo(ML[j][0], ML[j][1]);
          ng.lineTo(MR[j][0], MR[j][1]);
          ng.lineTo(MR[i][0], MR[i][1]);
          ng.closePath();
        }
        ng.fill();
      }
      ng.globalAlpha = 1;
    }
    blurCanvas(nc, 2);
    wg.setTransform(1, 0, 0, 1, 0, 0);
    wg.globalCompositeOperation = "lighter";
    wg.drawImage(nc, 0, 0);
    wg.globalCompositeOperation = "source-over";
    wg.globalAlpha = 1;
    this.tWash = texFromCanvas(gl, wc, false);
    this.uWorld = [x0, y0, 1 / (x1 - x0), 1 / (y1 - y0)];
  }

  buildTerrain() {
    const gl = this.gl, tv = this.tv, g = tv.hg, EX = tv.EXAG_TERRAIN;
    const { w, h, H, step } = g;
    // cavity: height vs a wide blur of itself (valleys > 0, crests < 0)
    const blur = (src, r) => {
      const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        let s = 0, c = 0;
        for (let k = -r; k <= r; k++) { const ii = i + k; if (ii >= 0 && ii < w) { s += src[j * w + ii]; c++; } }
        tmp[j * w + i] = s / c;
      }
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
        let s = 0, c = 0;
        for (let k = -r; k <= r; k++) { const jj = j + k; if (jj >= 0 && jj < h) { s += tmp[jj * w + i]; c++; } }
        out[j * w + i] = s / c;
      }
      return out;
    };
    const B = blur(blur(H, 7), 7);
    const data = new Float32Array(w * h * 8);
    const NE = EX * 2.6; // shading normals a bit stronger than the geometry
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const k = j * w + i;
        const hx = (H[j * w + Math.min(w - 1, i + 1)] - H[j * w + Math.max(0, i - 1)]) / (2 * step);
        const hy = (H[Math.min(h - 1, j + 1) * w + i] - H[Math.max(0, j - 1) * w + i]) / (2 * step);
        let nx = -hx * NE, ny = -hy * NE, nz = 1;
        const l = Math.hypot(nx, ny, nz);
        const o = k * 8;
        data[o] = g.x0 + i * step;
        data[o + 1] = g.y0 + j * step;
        data[o + 2] = H[k] * EX;
        data[o + 3] = H[k];
        data[o + 4] = nx / l; data[o + 5] = ny / l; data[o + 6] = nz / l;
        data[o + 7] = Math.max(-0.35, Math.min(0.6, (B[k] - H[k]) * 0.3));
      }
    }
    const idx = new Uint32Array((w - 1) * (h - 1) * 6);
    let q = 0;
    for (let j = 0; j < h - 1; j++) for (let i = 0; i < w - 1; i++) {
      const a = j * w + i, b = a + 1, c = a + w, d = c + 1;
      idx[q++] = a; idx[q++] = b; idx[q++] = d; idx[q++] = a; idx[q++] = d; idx[q++] = c;
    }
    this.terrain = makeVAO(gl, this.pTerrain, data, [["aPos", 3], ["aH", 1], ["aN", 3], ["aCav", 1]], idx);
    this.hRange = tv.hMax || (tv.scenery.terrain.max - tv.scenery.terrain.min);
  }

  buildBuildings() {
    const gl = this.gl, tv = this.tv;
    const out = tv.track.outline;
    const verts = [];
    const push = (x, y, z, nx, ny, nz, above, frac, imp) => verts.push(x, y, z, nx, ny, nz, above, frac, imp);
    const SKIRT = 8; // walls run this far (exaggerated m) below the lowest ground: never a gap
    this.bldStats = { n: 0, maxSlope: 0 };
    for (const b of tv.scenery.buildings || []) {
      let p = b.p.slice();
      if (p.length > 3 && p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1]) p.pop();
      if (p.length < 3) continue;
      if (area2(p) < 0) p.reverse();
      // ground under the whole footprint: corners, edge midpoints and an interior grid
      let gmin = Infinity, gmax = -Infinity, gsum = 0, gn = 0;
      const take = (x, y) => { const z = tv.z(x, y); gmin = Math.min(gmin, z); gmax = Math.max(gmax, z); gsum += z; gn++; };
      let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      for (let i = 0; i < p.length; i++) {
        const a = p[i], c = p[(i + 1) % p.length];
        take(a[0], a[1]); take((a[0] + c[0]) / 2, (a[1] + c[1]) / 2);
        bx0 = Math.min(bx0, a[0]); by0 = Math.min(by0, a[1]); bx1 = Math.max(bx1, a[0]); by1 = Math.max(by1, a[1]);
      }
      for (let x = bx0 + 2; x < bx1; x += 4) for (let y = by0 + 2; y < by1; y += 4) if (inPoly(x, y, p)) take(x, y);
      const zb = gmin - SKIRT;
      const zt = Math.max(gmax + 2.5, gsum / gn + Math.max(3, b.h) * tv.EXAG_BUILDING);
      this.bldStats.n++;
      (this.occluders ||= []).push({ p, bb: [bx0, by0, bx1, by1], zt });
      this.bldStats.maxSlope = Math.max(this.bldStats.maxSlope, gmax - gmin);
      // importance: circuit buildings (near the track, big) read first
      const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2;
      let dmin = 1e9;
      for (let i = 0; i < out.length; i += 2) dmin = Math.min(dmin, Math.hypot(out[i][0] - cx, out[i][1] - cy));
      const big = Math.min(1, Math.abs(area2(p)) / 2 / 3000);
      const imp = Math.max(0, Math.min(1, 1 - (dmin - 60) / 240)) * (0.5 + 0.5 * big);
      for (let i = 0; i < p.length; i++) {
        const a = p[i], c = p[(i + 1) % p.length];
        let nx = c[1] - a[1], ny = -(c[0] - a[0]);
        const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
        const ga = tv.z(a[0], a[1]), gc = tv.z(c[0], c[1]);
        push(a[0], a[1], zb, nx, ny, 0, zb - ga, 0, imp);
        push(c[0], c[1], zb, nx, ny, 0, zb - gc, 0, imp);
        push(c[0], c[1], zt, nx, ny, 0, zt - gc, 1, imp);
        push(a[0], a[1], zb, nx, ny, 0, zb - ga, 0, imp);
        push(c[0], c[1], zt, nx, ny, 0, zt - gc, 1, imp);
        push(a[0], a[1], zt, nx, ny, 0, zt - ga, 1, imp);
      }
      const tri = earcut(p);
      for (const t of tri) push(p[t][0], p[t][1], zt, 0, 0, 1, 99, 1, imp);
    }
    this.blds = makeVAO(gl, this.pBld, new Float32Array(verts),
      [["aPos", 3], ["aN", 3], ["aAbove", 1], ["aFrac", 1], ["aImp", 1]]);
  }

  buildTrack() {
    const gl = this.gl, tv = this.tv;
    const L = tv.meshLeft3 || tv.left3, R = tv.meshRight3 || tv.right3, O = tv.meshOut3 || tv.out3;
    if (!L || !R) return;
    const n = L.length;
    const RAISE = tv.TRACK_RAISE;
    const sp = tv.meshSpeed || tv.speed;
    const flat = [];
    const put = (p, z, col, u = 0) => flat.push(p[0], p[1], z, col[0], col[1], col[2], u);
    const asphalt = [0.03, 0.034, 0.042], under = [0.012, 0.013, 0.017];
    const orient = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      // skip the rare folded quad so a tight corner cannot flip winding
      if (orient(L[i], R[i], R[j]) * orient(L[i], R[j], L[j]) < 0) continue;
      const zl0 = L[i][2] + RAISE, zl1 = L[j][2] + RAISE, zr0 = R[i][2] + RAISE, zr1 = R[j][2] + RAISE;
      // top
      put(L[i], zl0, asphalt); put(R[i], zr0, asphalt); put(R[j], zr1, asphalt);
      put(L[i], zl0, asphalt); put(R[j], zr1, asphalt); put(L[j], zl1, asphalt);
      // skirts: a dark edge running down into the ground gives the ribbon thickness
      for (const [E, zt0, zt1] of [[L, zl0, zl1], [R, zr0, zr1]]) {
        const zb0 = E[i][2] - 5, zb1 = E[j][2] - 5;
        put(E[i], zt0, under); put(E[j], zt1, under); put(E[j], zb1, under);
        put(E[i], zt0, under); put(E[j], zb1, under); put(E[i], zb0, under);
      }
    }
    this.trackSurf = makeVAO(gl, this.pFlat, new Float32Array(flat), [["aPos", 3], ["aCol", 3], ["aU", 1]]);

    // kerbs on the slow corners: a strip 0.3..1.9 m outside each edge
    const kerb = [];
    let along = 0;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const seg = Math.hypot(O[j][0] - O[i][0], O[j][1] - O[i][1]);
      if (sp[i] < 0.32 && sp[j] < 0.32) {
        for (const E of [L, R]) {
          const off = (k, d) => {
            const ex = E[k][0] - O[k][0], ey = E[k][1] - O[k][1];
            const l = Math.hypot(ex, ey) || 1;
            return [E[k][0] + (ex / l) * d, E[k][1] + (ey / l) * d];
          };
          const a0 = off(i, 0.3), a1 = off(i, 1.1), b0 = off(j, 0.3), b1 = off(j, 1.1);
          const zi = E[i][2] + RAISE + 0.05, zj = E[j][2] + RAISE + 0.05;
          const c = [0, 0, 0];
          kerb.push(a0[0], a0[1], zi, ...c, along, a1[0], a1[1], zi, ...c, along, b1[0], b1[1], zj, ...c, along + seg,
            a0[0], a0[1], zi, ...c, along, b1[0], b1[1], zj, ...c, along + seg, b0[0], b0[1], zj, ...c, along + seg);
        }
      }
      along += seg;
    }
    this.kerbs = kerb.length ? makeVAO(gl, this.pFlat, new Float32Array(kerb), [["aPos", 3], ["aCol", 3], ["aU", 1]]) : null;

    // Glow strips on the two track edges only — never a third centreline.
    // Through corners the racing line (outline) hugs the inside; that edge
    // gets a brighter, more painterly stroke so it reads as the race line,
    // matching the photo. Straights stay two parallel strokes with a dark gap.
    const gv = [];
    const circR = (a, b, c) => {
      const ab = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
      const ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
      const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
      if (area < 1e-9) return Infinity;
      return (ab * bc * ca) / (4 * area);
    };
    const mid2 = L.map((p, i) => [(p[0] + R[i][0]) / 2, (p[1] + R[i][1]) / 2]);
    const walk = (i, dir, window = 16) => {
      let acc = 0, j = i;
      for (let s = 0; s < n; s++) {
        const k = (j + dir + n) % n;
        acc += Math.hypot(mid2[k][0] - mid2[j][0], mid2[k][1] - mid2[j][1]);
        j = k;
        if (acc >= window) break;
      }
      return j;
    };
    for (const [E, F] of [[L, R], [R, L]]) {
      let along = 0;
      const rawN = new Float32Array(n), rawP = new Float32Array(n);
      const rec = [];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const im = (i - 1 + n) % n;
        const pi = E[im], pj = E[j];
        let tx = pj[0] - pi[0], ty = pj[1] - pi[1];
        const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
        const nx = -ty, ny = tx;
        const inw = (F[i][0] - E[i][0]) * nx + (F[i][1] - E[i][1]) * ny > 0 ? 1 : -1;
        const dL = Math.hypot(O[i][0] - L[i][0], O[i][1] - L[i][1]);
        const dR = Math.hypot(O[i][0] - R[i][0], O[i][1] - R[i][1]);
        const tw = dL + dR || 1;
        const dE = Math.hypot(O[i][0] - E[i][0], O[i][1] - E[i][1]);
        const inner = Math.max(0, (0.5 - dE / tw) * 2);
        const corner = Math.max(0, 1 - sp[i] / 0.42);
        const boost = corner * (0.28 + 0.72 * inner);
        const c = tv.colorAtSpeed(sp[i]).map((v) => (v / 255) * (1 + 0.3 * boost));
        const z = E[i][2] + RAISE + 0.15;
        const mid = mid2[i];
        const midm = mid2[walk(i, -1)], midp = mid2[walk(i, 1)];
        const rad = circR(midm, mid, midp);
        const turn = (mid[0] - midm[0]) * (midp[1] - mid[1]) - (mid[1] - midm[1]) * (midp[0] - mid[0]);
        let mtx = midp[0] - midm[0], mty = midp[1] - midm[1];
        const ml = Math.hypot(mtx, mty) || 1;
        let cnX = -mty / ml, cnY = mtx / ml;
        if (turn < 0) { cnX = -cnX; cnY = -cnY; }
        // Only pinch the extrusion in a genuinely tight corner. A 500 m
        // threshold was catching gentle bends and made the glow width
        // wander along the straights (splotches, wobbly edges).
        const tight = Number.isFinite(rad) && rad < 36;
        const cR = tight ? rad : 0;
        const cx = mid[0] + cnX * cR, cy = mid[1] + cnY * cR;
        const limFor = (side) => {
          const dx = nx * side, dy = ny * side;
          let lim = 80;
          const ox = F[i][0] - E[i][0], oy = F[i][1] - E[i][1];
          const towardOpp = ox * dx + oy * dy;
          if (towardOpp > 0.2) lim = Math.min(lim, towardOpp * 0.85);
          if (cR > 0) {
            const ex = cx - E[i][0], ey = cy - E[i][1];
            const dist = Math.hypot(ex, ey);
            if (ex * dx + ey * dy > 0 && dist > 0.25) lim = Math.min(lim, dist * 0.75);
          }
          return Math.max(0.2, lim);
        };
        rawN[i] = limFor(-1);
        rawP[i] = limFor(1);
        rec.push({ nx, ny, inw, c, z, along, boost });
        along += Math.hypot(E[j][0] - E[i][0], E[j][1] - E[i][1]);
      }
      // Smooth limits so a single tight vertex cannot pinch or spike the strip.
      const smooth = (src) => {
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          out[i] = (src[(i - 2 + n) % n] + src[(i - 1 + n) % n] * 2 + src[i] * 3
            + src[(i + 1) % n] * 2 + src[(i + 2) % n]) / 9;
        }
        return out;
      };
      const limN = smooth(rawN), limP = smooth(rawP);
      for (let i = 0; i < n; i++) {
        const { nx, ny, inw, c, z, along, boost } = rec[i];
        gv.push(E[i][0], E[i][1], z, nx, ny, -1, ...c, along, inw, boost, limN[i],
                E[i][0], E[i][1], z, nx, ny, 1, ...c, along, inw, boost, limP[i]);
      }
    }
    const gi = [];
    for (let e = 0; e < 2; e++) {
      const base = e * n * 2;
      for (let i = 0; i < n; i++) {
        const a = base + i * 2, b = base + ((i + 1) % n) * 2;
        gi.push(a, a + 1, b + 1, a, b + 1, b);
      }
    }
    this.glow = makeVAO(gl, this.pGlow, new Float32Array(gv),
      [["aPos", 3], ["aNrm", 2], ["aSide", 1], ["aCol", 3], ["aAlong", 1], ["aIn", 1], ["aBoost", 1], ["aLim", 1]], new Uint32Array(gi));
  }

  /** Render the scene for a TrackView transform T into this.canvas. */
  render(T, view) {
    const gl = this.gl;
    const c = this.canvas;
    if (c.width !== T.w || c.height !== T.h) { c.width = T.w; c.height = T.h; }
    gl.viewport(0, 0, T.w, T.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const S = T.scale, W = T.w, Hh = T.h;
    const cy = view.yawC, sy = view.yawS, tc = view.tc;
    const sinT = view.tiltSin(), cosT = view.tilted ? Math.cos(Math.asin(sinT)) : 1;
    const dH = 4000;
    // column-major: clip = M * (x, y, z, 1)
    const M = new Float32Array([
      (2 * S * cy) / W, (2 * tc * S * sy) / Hh, (sy * sinT) / dH, 0,
      (-2 * S * sy) / W, (2 * tc * S * cy) / Hh, (cy * sinT) / dH, 0,
      0, (2 * T.lift) / Hh, -cosT / dH, 0,
      (2 * T.ox) / W - 1, 1 - (2 * T.oy) / Hh, 0, 1,
    ]);
    const L = view.lightDir();
    const common = (p) => {
      gl.useProgram(p.p);
      const u = p.u;
      gl.uniformMatrix4fv(u.uM, false, M);
      if (u.uRyAxis) gl.uniform2f(u.uRyAxis, sy, cy);
      if (u.uRyRange) gl.uniform2f(u.uRyRange, view.ryRange[0], view.ryRange[1]);
      if (u.uBounds) gl.uniform4f(u.uBounds, ...this.bounds);
      if (u.uFog) gl.uniform3f(u.uFog, 0.05, 0.055, 0.068);
      if (u.uCenter) gl.uniform3f(u.uCenter, ...view.circuitCenter);
      if (u.uLight) gl.uniform3f(u.uLight, ...L);
      if (u.uWorld) gl.uniform4f(u.uWorld, ...this.uWorld);
    };
    const bindTex = (p, name, unit, tex) => {
      if (!p.u[name]) return;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(p.u[name], unit);
    };
    const draw = (m) => {
      gl.bindVertexArray(m.vao);
      if (m.type) gl.drawElements(gl.TRIANGLES, m.count, m.type, 0);
      else gl.drawArrays(gl.TRIANGLES, 0, m.count);
    };

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);

    common(this.pTerrain);
    gl.uniform1f(this.pTerrain.u.uHRange, this.hRange);
    bindTex(this.pTerrain, "uOverlay", 0, this.tOverlay);
    bindTex(this.pTerrain, "uAO", 1, this.tAO);
    bindTex(this.pTerrain, "uWash", 2, this.tWash);
    draw(this.terrain);

    if (this.roads) {
      common(this.pFlat);
      gl.uniform1f(this.pFlat.u.uKerb, 0);
      draw(this.roads);
    }

    common(this.pBld);
    bindTex(this.pBld, "uWash", 2, this.tWash);
    draw(this.blds);

    if (this.trackSurf) {
      common(this.pFlat);
      gl.uniform1f(this.pFlat.u.uKerb, 0);
      draw(this.trackSurf);
      if (this.kerbs && S > 8) {
        gl.uniform1f(this.pFlat.u.uKerb, 1);
        draw(this.kerbs);
      }
      // neon edges: additive, depth-tested so buildings in front hide them
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
      gl.depthMask(false);
      common(this.pGlow);
      const d = T.dpr, zf = Math.min(2.2, 1 + 0.35 * Math.log2(Math.max(1, T.zoom)));
      const bloomPx = 21 * d * zf, corePx = 2.4 * d * zf;
      gl.uniform1f(this.pGlow.u.uWidth, bloomPx / S);
      gl.uniform1f(this.pGlow.u.uCore, corePx / bloomPx);
      draw(this.glow);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }
    gl.bindVertexArray(null);
    return c;
  }
}
