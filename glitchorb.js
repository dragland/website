// glitch's orb, cut down for the desk: the shader from github.com/dragland/glitch (plugin/orb.glsl)
// without the subagent moons, tool ticks, context tide and pill, and a small driver in place of
// plugin/orb.mjs. Patterns, palettes, motions and the beep synth are Beep Jev's (Yohei Nakajima).
import * as THREE from 'three';

const FRAG = /* glsl */`
uniform vec4 primary; uniform vec4 secondary; uniform vec4 bg;
uniform float itemPx; uniform float diameter; uniform float glowBlur; uniform float glowAlpha;
uniform float pattern; uniform float pattern2; uniform float patMix;
uniform vec2 eye; uniform float lens; uniform float lensSize; uniform float eyeGlow; uniform float aa;
uniform vec2 scroll; uniform float ringPhase; uniform float swellPhase; uniform float swellDrift;
uniform float reveal; uniform float flash; uniform float radar; uniform float radarAngle;
uniform float comet; uniform float cometAngle; uniform vec4 pings; uniform float pingDir; uniform float ring;
in vec2 vUv; out vec4 fragColor;

const float GLOBE = 0.75, LIMB = 0.22, MOAT = 0.55, TAU = 6.2831853;
vec4 over(vec4 top, vec4 under) { return top + under * (1.0 - top.a); }
vec4 pm(vec4 c, float a) { return vec4(c.rgb * c.a * a, c.a * a); }
float up(float x, float a, float b) { return clamp((x - a) / max(b - a, 1e-4), 0.0, 1.0); }
uint mix32(uint x) { x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; return x ^ (x >> 16); }
float hash(vec2 p) { ivec2 i = ivec2(p); return float(mix32(uint(i.x) ^ mix32(uint(i.y) + 0x9e3779b9u)) >> 8) * (1.0 / 16777216.0); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float turbulence(vec2 p) { float v = 0.0, a = 0.5, f = 0.65; for (int o = 0; o < 3; o++) { v += a * vnoise(p * f); f *= 2.0; a *= 0.5; } return v / 0.875; }
vec4 dots(vec2 p, float period, float r) {
  float h = period * 0.5, d1 = length(mod(p, period) - h), d2 = length(mod(p - h, period) - h);
  return over(pm(primary, 1.0 - up(d1, r - aa * 0.5, r + aa * 0.5)), pm(secondary, 1.0 - up(d2, r - aa * 0.5, r + aa * 0.5)));
}
vec4 bands(float v) {
  float m = mod(v, 40.0);
  float a1 = (m < 10.0) ? m / 10.0 : (m < 11.0 ? 11.0 - m : 0.0);
  float a2 = (m >= 20.0 && m < 30.0) ? (m - 20.0) / 10.0 : (m >= 30.0 && m < 31.0 ? 31.0 - m : 0.0);
  return over(pm(primary, a1), pm(secondary, a2));
}
vec4 patternColor(int pat, vec2 q, vec2 q0, float R) {
  if (pat == 0) {
    float m = mod(length(q0) + ringPhase, 42.0);
    return over(pm(primary, up(m, 13.0, 14.0) * (1.0 - up(m, 16.0, 17.0))), pm(secondary, up(m, 28.0, 29.0) * (1.0 - up(m, 31.0, 32.0))));
  }
  if (pat == 1) {
    vec2 p = q + 7.0, t = mod(p, 28.0) - 14.0;
    vec3 rgb = (t.x * t.y < 0.0) ? primary.rgb : secondary.rgb;
    float h = hash(floor(p / 14.0)), on = step(h, reveal);
    rgb = mix(rgb, vec3(1.0), clamp(1.0 - (reveal - h) / 0.10, 0.0, 1.0) * on * flash * 0.8);
    float a = mix(0.10, 1.0, on); return vec4(rgb * a, a);
  }
  if (pat == 2) {
    vec2 p = q0 + R;
    float und = 9.0 * sin(q0.x * 0.045 + swellPhase) + 4.0 * sin(q0.x * 0.11 - 2.0 * swellPhase + q0.y * 0.02);
    return bands(0.5 * length(p) + 0.5 * (p.y + und) + 0.25 * und + swellDrift);
  }
  if (pat == 3) return dots(q + 10.0, 20.0, 2.828);
  if (pat == 4) {
    float t = mod(dot(q, vec2(0.70710678, -0.70710678)), 20.0);
    return mix(pm(secondary, 1.0), pm(primary, 1.0), up(t, 10.0 - aa * 0.5, 10.0 + aa * 0.5) * (1.0 - up(t, 20.0 - aa, 20.0)));
  }
  if (pat == 5) {
    float g = clamp(dot(q0 / (2.0 * R), vec2(0.70710678)) * 0.70710678 + 0.5, 0.0, 1.0);
    return vec4(mix(primary.rgb, secondary.rgb, g) * turbulence(q + R), 1.0);
  }
  return dots(q + 6.0, 12.0, 1.55) * 0.4;
}
void main() {
  vec2 c = (vUv - 0.5) * itemPx; c.y = -c.y;                  // the shader's y points down, as in Qt
  float R = diameter * 0.5, d = length(c), ang = atan(c.y, c.x), dn = d;
  float sigma = max(glowBlur * 0.5, 1.0), outside = max(dn - R, 0.0);
  float room = 1.0 - up(d, itemPx * 0.5 - 70.0, itemPx * 0.5 - 2.0);
  vec4 col = pm(secondary, glowAlpha * room * exp(-0.5 * (outside * outside) / (sigma * sigma)));
  if (ring > 0.0) {
    float rr = R * (1.0 + ring) - 2.0 * (1.0 + ring), w = 4.0 * (1.0 + ring);
    col = over(vec4((1.0 - up(abs(d - rr), w * 0.5 - aa, w * 0.5)) * 0.2 * (1.0 - ring)), col);
  }
  for (int i = 0; i < 4; i++) {
    float u = pings[i]; if (u <= 0.0) continue;
    float rr = pingDir > 0.0 ? R * (1.0 + 0.5 * u) : R * (1.5 - 0.5 * u);
    float a = pingDir > 0.0 ? 0.28 * (1.0 - u) : 0.22 * u;
    col = over(pm(secondary, a * (1.0 - up(abs(dn - rr), 1.5 - aa, 1.5))), col);
  }
  float inside = 1.0 - up(dn, R - aa - 4.0, R);
  if (inside > 0.0) {
    float r = clamp(dn / R, 0.0, 0.9995), k = r / max(d, 1e-3), nz = sqrt(1.0 - r * r);
    vec2 t = c + (vec2(atan(c.x * k, nz), asin(clamp(c.y * k, -1.0, 1.0))) * R - c) * GLOBE;
    vec2 f = t - eye; float fr2 = dot(f, f);
    vec2 q0 = f * (1.0 - lens * exp(-fr2 / (lensSize * lensSize))), q = q0 + scroll;
    vec4 A = patternColor(int(pattern + 0.5), q, q0, R);
    if (patMix > 0.0) A = mix(A, patternColor(int(pattern2 + 0.5), q, q0, R), patMix);
    A *= 1.0 - pow(up(dn, R * (1.0 - LIMB), R * 0.995), 1.5);
    float moat = (sqrt(fr2) - 1.55 * lensSize) / (0.55 * lensSize);
    A *= 1.0 - MOAT * min(lens * 1.6, 1.0) * exp(-moat * moat);
    vec4 body = over(A, pm(bg, 0.9));
    float edge = R - dn;
    body = over(pm(secondary, 0.25 * exp(-0.5 * (edge * edge) / 400.0)), body);
    float gs = lensSize * 0.8;
    body.rgb += primary.rgb * eyeGlow * exp(-fr2 / (gs * gs));
    if (radar > 0.0) body.rgb += primary.rgb * exp(-mod(radarAngle - ang, TAU) / 0.8) * radar * (1.0 - up(dn, R - 3.0, R - 2.0));
    vec4 rim = vec4(mix(secondary.rgb, vec3(1.0), 0.8 * flash), secondary.a);
    float rd = (R - dn) / 4.5;
    body = over(pm(rim, 0.55 * exp(-0.5 * rd * rd)), body);
    if (comet > 0.0) {
      float cd = (dn - R + 1.0) / 2.6;
      body = mix(body, vec4(primary.rgb * 0.4 + 0.6, 1.0), exp(-mod(cometAngle - ang, TAU) / 1.1) * exp(-0.5 * cd * cd) * comet);
    }
    col = mix(col, body, inside);
  }
  fragColor = col;
}`;

const PALETTES = {
  electric:['#00f0ff', '#ff0055', '#08080c'], sunset:['#ff7b54', '#ffb26b', '#1a0b12'], ocean:['#00a8cc', '#27496d', '#011520'],
  citrus:['#b2d826', '#ffcc00', '#121808'], candy:['#ff99cc', '#cc99ff', '#1a081c'], mono:['#ffffff', '#888888', '#0a0a0a'], mint:['#4de3a4', '#17877a', '#04130f'],
};
const PATTERNS = { rings:0, checker:1, waves:2, dots:3, stripes:4, noise:5, fine:6 };
const MOTION = { breathe:4, orbit:4, wobble:2, bounce:1, still:1 };
// glitch's fallback reactions (config/reactions.json), played as a loop: it idles at the desk, now and then works
const LOOP = [
  { s:7, palette:'electric', pattern:'rings', motion:'breathe', energy:.5 },
  { s:5, palette:'ocean', pattern:'dots', motion:'breathe', energy:.35, work:1 },
  { s:4, palette:'ocean', pattern:'waves', motion:'orbit', energy:.4, work:1, look:1 },
  { s:4, palette:'citrus', pattern:'checker', motion:'wobble', energy:.5, work:1, make:1 },
  { s:3, palette:'electric', pattern:'dots', motion:'orbit', energy:.5, work:1, run:1 },
  { s:6, palette:'sunset', pattern:'rings', motion:'breathe', energy:.6 },
];
const HELLO = { palette:'mint', pattern:'rings', motion:'bounce', energy:.7, voice:'chirp', base:520, rate:7, mood:'excited' };
const PX = 260, PAD = 150, ITEM = PX + 2 * PAD;   // shader units: the orb is PX across in a quad ITEM wide

const rgba = h => { const n = parseInt(h.slice(1), 16); return new THREE.Vector4((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255, 1); };
const swing = t => .5 - .5 * Math.cos(2 * Math.PI * t);
const outCubic = u => 1 + (u - 1) ** 3;

export function glitchOrb(worldSize) {
  const U = {
    primary:{ value:rgba('#00f0ff') }, secondary:{ value:rgba('#ff0055') }, bg:{ value:rgba('#08080c') },
    itemPx:{ value:ITEM }, diameter:{ value:PX }, glowBlur:{ value:40 }, glowAlpha:{ value:.25 },
    pattern:{ value:0 }, pattern2:{ value:0 }, patMix:{ value:0 },
    eye:{ value:new THREE.Vector2() }, lens:{ value:.62 }, lensSize:{ value:34 }, eyeGlow:{ value:.62 }, aa:{ value:1 },
    scroll:{ value:new THREE.Vector2() }, ringPhase:{ value:0 }, swellPhase:{ value:0 }, swellDrift:{ value:0 },
    reveal:{ value:.3 }, flash:{ value:0 }, radar:{ value:0 }, radarAngle:{ value:0 }, comet:{ value:0 }, cometAngle:{ value:0 },
    pings:{ value:new THREE.Vector4() }, pingDir:{ value:1 }, ring:{ value:0 },
  };
  const side = worldSize * ITEM / PX;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(side, side), new THREE.ShaderMaterial({
    glslVersion:THREE.GLSL3, uniforms:U, transparent:true, depthWrite:false, premultipliedAlpha:true, toneMapped:false,
    vertexShader:`out vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader:FRAG,
  }));

  const S = { clock:0, k:-1, left:0, look:{}, from:null, colors:null, mixT:1, motion:'breathe', ampT:1, phase:0,
    energy:.5, eye:new THREE.Vector2(), lid:1, blinkT:-1, nextBlink:3, edits:0, editAt:-9, pingAt:[-9, -9, -9, -9], voice:0,
    hello:-1, beeps:[], wander:new THREE.Vector2(), wanderIn:1 };

  function apply(r) {
    const p = PALETTES[r.palette];
    S.colors = { from:[U.primary.value.clone(), U.secondary.value.clone(), U.bg.value.clone()], to:p.map(rgba), t:0 };
    const pat = PATTERNS[r.pattern];
    if (pat !== U.pattern.value) { U.pattern2.value = U.pattern.value; U.pattern.value = pat; S.mixT = 0; }
    if (r.motion !== S.motion) { S.motion = r.motion; S.ampT = 0; S.phase = 0; }
    S.energy = r.energy; S.look = r;
    if (r.make) S.edits = 0;
  }
  const ping = () => { let o = 0; for (let i = 1; i < 4; i++) if (S.pingAt[i] < S.pingAt[o]) o = i; S.pingAt[o] = S.clock; };

  // hovered: it turns to you and says hello. target: where the eye should look, in [-1,1] of the orb's view
  function step(dt, { target, hovered, pxPerItem }) {
    dt = Math.min(dt, .1); const c = (S.clock += dt);
    if (hovered && S.hello < 0) { S.hello = c; apply(HELLO); }
    if (!hovered && S.hello >= 0 && c - S.hello > 2.4) { S.hello = -1; S.left = 0; }
    if (S.hello < 0 && (S.left -= dt) <= 0) { S.k = (S.k + 1) % LOOP.length; S.left = LOOP[S.k].s; apply(LOOP[S.k]); }
    const r = S.look, work = S.hello < 0 && r.work;

    if (S.colors) { const C = S.colors; C.t = Math.min(1, C.t + dt / .7); const e = outCubic(C.t);
      [U.primary, U.secondary, U.bg].forEach((u, i) => u.value.copy(C.from[i]).lerp(C.to[i], e)); }
    S.mixT = Math.min(1, S.mixT + dt / .4); U.patMix.value = 1 - (S.mixT < .5 ? 2 * S.mixT ** 2 : 1 - 2 * (1 - S.mixT) ** 2);
    S.ampT = Math.min(1, S.ampT + dt / .45);

    // blink, and the eye: on you (or your cursor); while it works with nobody about, it wanders
    if ((S.nextBlink -= dt) <= 0) { S.blinkT = 0; S.nextBlink = 2.6 + Math.random() * 3.6; }
    if (S.blinkT >= 0) { const b = (S.blinkT += dt); S.lid = b < .07 ? 1 - .92 * (b / .07) ** 2 : b < .18 ? .08 + .92 * (1 - (1 - (b - .07) / .11) ** 2) : (S.blinkT = -1, 1); }
    if ((S.wanderIn -= dt) <= 0) { S.wanderIn = 1.1; const a = Math.random() * 6.283, d = 22 * (.3 + .7 * Math.random()); S.wander.set(Math.cos(a) * d, Math.sin(a) * d); }
    const want = S.hello >= 0 ? new THREE.Vector2(0, -4)
      : r.look ? new THREE.Vector2(34 * Math.cos(c * 1.3) + 6 * Math.sin(c * 5), 26 * Math.sin(c * 1.3) + 5 * Math.cos(c * 4))
      : r.make && c - S.editAt < 1.2 ? new THREE.Vector2(-4, 18)
      : target ? new THREE.Vector2(target.x * 25, -target.y * 25) : S.wander;
    S.eye.lerp(want, 1 - Math.pow(.9, dt * 60));

    // its voice: the beep envelope drives the pings, the glow and the rings
    let env = 0; for (const b of S.beeps) { const u = (performance.now() / 1000 - b.t) / b.d; if (u > 0 && u < 1) env = Math.max(env, Math.sin(Math.PI * u)); }
    if (env > .5 && S.voice <= .5) ping();
    S.voice += (env - S.voice) * (1 - Math.exp(-dt / .09));
    S.beeps = S.beeps.filter(b => performance.now() / 1000 - b.t < b.d);

    if (S.hello >= 0) U.ringPhase.value -= (8 + 140 * S.voice) * dt;
    else if (r.pattern === 'rings') U.ringPhase.value -= 6 * dt;
    const pace = work ? .5 : 1;
    U.swellPhase.value = (U.swellPhase.value + 1.57 * pace * dt) % 6.283;
    U.swellDrift.value = (U.swellDrift.value - 10 * pace * dt) % 40;
    if (work) U.scroll.value.x += 9 * dt, U.scroll.value.y += 5 * dt;
    U.radarAngle.value = (U.radarAngle.value + 3.6 * dt) % 6.283; U.cometAngle.value = (U.cometAngle.value + 7 * dt) % 6.283;
    U.radar.value += ((r.look && S.hello < 0 ? .36 : 0) - U.radar.value) * Math.min(1, dt / .25);
    U.comet.value += ((r.run && S.hello < 0 ? 1 : 0) - U.comet.value) * Math.min(1, dt / .3);
    if (r.make && S.hello < 0 && c - S.editAt > .7) { S.editAt = c; S.edits++; U.flash.value = 1; }
    U.flash.value *= Math.exp(-7 * dt);
    U.reveal.value += (.06 + .72 * (1 - Math.exp(-.5 * Math.max(1, S.edits))) - U.reveal.value) * Math.min(1, dt / .22);
    const pg = U.pings.value; ['x', 'y', 'z', 'w'].forEach((k, i) => { const x = (c - S.pingAt[i]) / .8; pg[k] = x > 0 && x < 1 ? x : 0; });
    U.ring.value = S.hello >= 0 ? (() => { const e = (c - S.hello) % 1; return e < .75 ? .001 + .999 * outCubic(e / .75) : 0; })() : 0;

    const dia = PX * (.9 + .25 * S.energy) + 5 * S.voice;
    U.diameter.value = dia; U.glowBlur.value = Math.min(130, 40 + 60 * S.energy + 80 * S.voice); U.glowAlpha.value = .25 + .22 * S.voice;
    U.eye.value.copy(S.eye); U.lens.value = (.62 + .06 * S.voice) * S.lid; U.lensSize.value = 30 + S.energy * 8 + 7 * S.voice;
    U.eyeGlow.value = (.62 + .3 * S.voice) * (.2 + .8 * S.lid);
    U.aa.value = Math.max(.25, ITEM / Math.max(1, pxPerItem));

    // its body moves the way glitch's does: breathe, orbit, wobble, bounce
    S.phase += dt; const d = MOTION[S.motion] || 4, s = swing((S.phase % d) / d), a = S.ampT;
    const m = { x:0, y:0, rot:0, k:1 };
    if (S.motion === 'breathe') m.k = 1 + .15 * s * a;
    else if (S.motion === 'orbit') { m.x = 20 * Math.cos(6.283 * S.phase / d) * a; m.y = 20 * Math.sin(6.283 * S.phase / d) * a; }
    else if (S.motion === 'wobble') { const w = 2 * s - 1; m.rot = 5 * w * a * Math.PI / 180; m.k = 1 + .05 * w * a; }
    else if (S.motion === 'bounce') m.y = -24 * s * a;
    return { x:(m.x + S.eye.x * .2) / ITEM * side, y:-(m.y + S.eye.y * .2) / ITEM * side, rot:-m.rot, k:m.k };
  }

  // Beep Jev's syllable (glitch's libexec/cue is the same synth, in Python)
  function beep(ac, out) {          // no audio context: the orb still mouths the beeps
    const r = HELLO, n = 2 + Math.floor(Math.random() * 2), stepS = 1 / Math.max(2, r.rate);
    const now = () => ac ? ac.currentTime : performance.now() / 1000;
    let t = now() + .03;
    for (let i = 0; i < n; i++) {
      let h = r.base * (.8 + Math.random() * .4) * (Math.random() > .5 ? 1.2 : 1);
      const p = (.1 + r.energy * .1) * .6, x = .3 + r.energy * .3;
      S.beeps.push({ t:performance.now() / 1000 + (t - now()), d:p });
      if (ac) { const o = ac.createOscillator(), g = ac.createGain();
      o.type = 'sine'; o.frequency.setValueAtTime(h, t); o.frequency.exponentialRampToValueAtTime(h * 1.5, t + p);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(x * .5, t + .02); g.gain.exponentialRampToValueAtTime(.01, t + p);
      g.gain.linearRampToValueAtTime(0, t + p + .05);
      o.connect(g).connect(out); o.start(t); o.stop(t + p + .06); }
      t += stepS + (Math.random() - .5) * .5 * stepS;
    }
  }
  return { mesh, U, step, beep, side };
}
