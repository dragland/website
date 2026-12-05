import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { ParametricGeometry } from 'three/addons/geometries/ParametricGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PROJECTS, T, COMMS } from './content.js';
import { glitchOrb } from './glitchorb.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { OutlinePass } from 'three/addons/postprocessing/OutlinePass.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

// every download starts now, in parallel; each part of the scene awaits only its own
const gltf = new GLTFLoader().setDRACOLoader(new DRACOLoader().setDecoderPath(typeof DRACO_PATH === 'string' ? DRACO_PATH : 'https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/'));
const model = f => gltf.loadAsync(f).then(g => g.scene).catch(e => { console.warn(f, e); return new THREE.Group(); });
const image = f => new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = f; });
const texture = f => new THREE.TextureLoader().loadAsync(f);
const ASSET = { props:model('props.glb'), rover:model('rover.glb'), shodan:image('shodan.webp'), ssi:image('ssi_logo.png'), seal:image('stanford_seal.webp'),
  resume:texture('resume_desk.webp'), fur:texture(matchMedia('(pointer: coarse)').matches ? 'cat_albedo_1k.webp' : 'cat_albedo.webp'), furNormal:texture('cat_normal.webp') };

// the loading bar in index.html: each stage moves it, and the pause lets the browser paint it between chunks of work
const boot = document.getElementById('boot');
const loaded = p => { boot.style.setProperty('--p', p); return new Promise(r => setTimeout(r)); };
await loaded(.15);

// modelled props, built in Blender by blender/build.py
const GLB = await ASSET.props;
await loaded(.35);
const glb = name => GLB.getObjectByName(name);
function fromGLB(prefix, mats, group = new THREE.Group()) {
  GLB.updateMatrixWorld(true);
  GLB.traverse(n => {
    if (!n.isMesh || !n.name.startsWith(prefix + '_')) return;
    let m = mats[n.name.slice(prefix.length + 1)] ?? mats['*']; if (!m) return;
    if (n.geometry.attributes.color && !m.vertexColors) { m = m.clone(); m.vertexColors = true; }
    if (m.map?.isCanvasTexture && m.map.flipY) { m.map.flipY = false; m.map.needsUpdate = true; }   // glTF uvs run top-down
    const mesh = new THREE.Mesh(n.geometry, m); mesh.applyMatrix4(n.matrixWorld); mesh.name = n.name; group.add(mesh);
  });
  return group;
}
const glassMat = (o = {}) => matchMedia('(pointer: coarse)').matches
  ? new THREE.MeshPhysicalMaterial({ color:'#ffffff', roughness:.03, transparent:true, opacity:.22, envMapIntensity:1.8, specularIntensity:1, depthWrite:false, ...o })
  : new THREE.MeshPhysicalMaterial({ color:'#ffffff', roughness:.03, transmission:1, thickness:.006, ior:1.5, envMapIntensity:1.6, specularIntensity:1, ...o });
// liquid and ice stay out of the transmission pass, or the glass around them would hide them
const whisky = (o = {}) => new THREE.MeshPhysicalMaterial({ color:'#a24e14', emissive:'#4a1a04', roughness:.06, clearcoat:1, envMapIntensity:1.4, ...o });
const iceMat = () => new THREE.MeshPhysicalMaterial({ color:'#d8e6ee', emissive:'#0e0d0b', roughness:.12, clearcoat:1, envMapIntensity:1.8 });

// ================= renderer =================
const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias:true, powerPreference:'high-performance' });
let dpr = Math.min(devicePixelRatio, 2);
renderer.setPixelRatio(dpr);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false;               // the room is still; re-render shadows only when something moves

const scene = new THREE.Scene();
scene.background = new THREE.Color('#020305');
const camera = new THREE.PerspectiveCamera(60, 1, .01, 300);
const coarse = matchMedia('(pointer: coarse)').matches;
const Q = new URLSearchParams(location.search);
let lang = Q.get('lang') || localStorage.getItem('lang') || 'en';
const L = () => T[lang];
const HOLO_HEX = { pink:'#ff4fd2', green:'#3dffa4', cyan:'#4fdcff', violet:'#a77bff' }[Q.get('holo')] || '#4fdcff';
document.documentElement.style.setProperty('--holo', HOLO_HEX);
const HOLO_C = new THREE.Color(HOLO_HEX);
const CJK = '"Noto Sans CJK SC", "PingFang SC", "Microsoft YaHei"';
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type:THREE.HalfFloatType, samples:coarse ? 0 : 2 }));
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), .35, .35, 1.25); if (Q.get('bloom') !== '0') composer.addPass(bloom);
// what you can use lights up on hover, the way games mark it; the outline re-renders the scene, so it only runs while something is hovered
const auraHot = new OutlinePass(new THREE.Vector2(1, 1), scene, camera);
auraHot.visibleEdgeColor.set('#e8fbff'); auraHot.hiddenEdgeColor.set('#000'); auraHot.edgeStrength = 3.2; auraHot.edgeGlow = .8; auraHot.edgeThickness = 1.6; auraHot.enabled = false; composer.addPass(auraHot);
// tone mapping, then vignette and film grain, in one full-screen pass
const output = new OutputPass(), grain = output; output.uniforms.time = { value:0 };
output.material.fragmentShader = output.material.fragmentShader
  .replace('void main() {', 'uniform float time;\nfloat grainHash(vec2 p){ return fract(sin(dot(p,vec2(12.9898,78.233))+time)*43758.5453); }\nvoid main() {')
  .replace(/}\s*$/, '\tvec2 vd = vUv - 0.5; gl_FragColor.rgb *= mix(0.62, 1.0, smoothstep(0.85, 0.25, length(vd * vec2(1.0, 0.85))));\n\tgl_FragColor.rgb += (grainHash(vUv * 1000.0) - 0.5) * 0.035;\n}');
composer.addPass(output);

// ================= helpers =================
// phones paint the big room surfaces at half resolution: a quarter of the pixels to draw and upload, the difference is invisible at phone size
const ROOM = coarse ? .5 : 1;
function canvasTex(w, h, draw, srgb = true, scale = 1) {
  const c = document.createElement('canvas'); c.width = w * scale; c.height = h * scale; const x = c.getContext('2d'); x.scale(scale, scale); draw(x, w, h);
  const t = new THREE.CanvasTexture(c); if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.userData = { c, x, draw, w, h }; return t;
}
function redraw(t) { const { x, draw, w, h } = t.userData; x.clearRect(0, 0, w, h); draw(x, w, h); t.needsUpdate = true; }
const shadowAll = (o, cast = true) => o.traverse(m => { if (m.isMesh) { m.castShadow = cast; m.receiveShadow = true; } });
function roundedRect(w, h, r, x = 0, y = 0) {
  const s = new THREE.Shape();
  s.moveTo(x - w/2 + r, y - h/2);
  s.lineTo(x + w/2 - r, y - h/2); s.quadraticCurveTo(x + w/2, y - h/2, x + w/2, y - h/2 + r);
  s.lineTo(x + w/2, y + h/2 - r); s.quadraticCurveTo(x + w/2, y + h/2, x + w/2 - r, y + h/2);
  s.lineTo(x - w/2 + r, y + h/2); s.quadraticCurveTo(x - w/2, y + h/2, x - w/2, y + h/2 - r);
  s.lineTo(x - w/2, y - h/2 + r); s.quadraticCurveTo(x - w/2, y - h/2, x - w/2 + r, y - h/2);
  return s;
}
function pill(w, h, x = 0, y = 0, seg = 48) {
  const r = h / 2, a = w / 2 - r, pts = [];
  for (let i = 0; i < seg; i++) { const t = -Math.PI/2 + i / seg * Math.PI; pts.push(new THREE.Vector2(x + a + Math.cos(t) * r, y + Math.sin(t) * r)); }
  for (let i = 0; i < seg; i++) { const t = Math.PI/2 + i / seg * Math.PI; pts.push(new THREE.Vector2(x - a + Math.cos(t) * r, y + Math.sin(t) * r)); }
  return new THREE.Shape(pts);
}
const asHole = s => new THREE.Path(s.getPoints().slice().reverse());
// fine grain on painted textures, composited on the GPU from two pre-made noise tiles (reading pixels back was a third of load time on phones):
// add one tile, invert, add the other, invert back: x + a − b, the same spread as the per-pixel noise it replaces
const grainTile = () => { const c = document.createElement('canvas'); c.width = c.height = 256; const x = c.getContext('2d'), d = x.createImageData(256, 256);
  for (let i = 0; i < d.data.length; i += 4) { d.data[i] = d.data[i + 1] = d.data[i + 2] = Math.random() * 255; d.data[i + 3] = 255; } x.putImageData(d, 0, 0); return c; };
const GRAIN = [grainTile(), grainTile()];
const noisy = (x, w, h, amt) => {
  x.save(); const k = Math.min(1, amt * .7071 / 255), pat = GRAIN.map(c => x.createPattern(c, 'repeat'));
  const add = p => { x.globalCompositeOperation = 'lighter'; x.globalAlpha = k; x.fillStyle = p; x.fillRect(0, 0, w, h); x.globalAlpha = 1; };
  const invert = () => { x.globalCompositeOperation = 'difference'; x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); };
  add(pat[0]); invert(); add(pat[1]); invert(); x.restore();
};

// surface relief without polygons: paint a height field, derive a normal map from it
function surface(w0, h0, paint, { strength = 2, rough = null, repeat = [1, 1], scale = ROOM } = {}) {
  const w = w0 * scale, h = h0 * scale; strength *= scale;
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.scale(scale, scale); paint(x, w0, h0);
  const src = x.getImageData(0, 0, w, h).data, out = new ImageData(w, h), o8 = out.data, s = strength / 255;
  for (let j = 0; j < h; j++) {
    const row = j * w, up = ((j + h - 1) % h) * w, dn = ((j + 1) % h) * w;
    for (let i = 0; i < w; i++) {
      const l = i ? i - 1 : w - 1, r = i < w - 1 ? i + 1 : 0, o = (row + i) * 4;
      const dx = (src[(row + l) * 4] - src[(row + r) * 4]) * s, dy = (src[(up + i) * 4] - src[(dn + i) * 4]) * s, n = 127.5 / Math.sqrt(dx * dx + dy * dy + 1);
      o8[o] = dx * n + 127.5; o8[o + 1] = 127.5 - dy * n; o8[o + 2] = n + 127.5; o8[o + 3] = 255;
    }
  }
  const nc = document.createElement('canvas'); nc.width = w; nc.height = h; nc.getContext('2d').putImageData(out, 0, 0);
  const mk = cv => { const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); t.anisotropy = 8; return t; };
  const res = { normal:mk(nc) };
  if (rough) { const rc = document.createElement('canvas'); rc.width = w; rc.height = h; const rx = rc.getContext('2d'); rx.scale(scale, scale); rough(rx, w0, h0); res.rough = mk(rc); }
  return res;
}
const smudges = (x, w, h, base, n, amp) => { x.fillStyle = `rgb(${base},${base},${base})`; x.fillRect(0, 0, w, h);
  for (let i = 0; i < n; i++) { const r = 8 + Math.random() * 60, g = x.createRadialGradient(0, 0, 0, 0, 0, r), v = base + (Math.random() - .5) * amp;
    g.addColorStop(0, `rgba(${v},${v},${v},.35)`); g.addColorStop(1, `rgba(${v},${v},${v},0)`); x.save(); x.translate(Math.random() * w, Math.random() * h); x.fillStyle = g; x.fillRect(-r, -r, 2 * r, 2 * r); x.restore(); } };

// ================= environment: a dark room with a cool window and warm strips, for reflections =================
{
  const env = new THREE.Scene();
  env.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), new THREE.MeshBasicMaterial({ color:'#07080a', side:THREE.BackSide })));
  const panel = (w, h, color, pos, look) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color, side:THREE.DoubleSide })); m.position.copy(pos); m.lookAt(look); env.add(m); };
  panel(7, 4, new THREE.Color('#5d78a8').multiplyScalar(.8), new THREE.Vector3(0, 2, -8), new THREE.Vector3(0, 0, 0));      // the viewport
  panel(.3, 9, new THREE.Color('#ffb070').multiplyScalar(3), new THREE.Vector3(-6, 3, 0), new THREE.Vector3(0, 0, 0));      // warm coves
  panel(.3, 9, new THREE.Color('#ffb070').multiplyScalar(3), new THREE.Vector3(6, 3, 0), new THREE.Vector3(0, 0, 0));
  panel(9, .25, new THREE.Color('#fff0dc').multiplyScalar(1.5), new THREE.Vector3(0, 8, 0), new THREE.Vector3(0, 0, 0));
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(env, .02).texture;
  scene.environmentIntensity = .9;
}

// ================= materials =================
function panelTex(rx, ry) {
  const t = canvasTex(512, 512, (x, w, h) => {
    x.fillStyle = '#2b2e34'; x.fillRect(0, 0, w, h); noisy(x, w, h, 5);
    x.fillStyle = 'rgba(255,255,255,.025)'; for (let i = 0; i < 70; i++) x.fillRect(0, Math.random() * h, w, 1);        // faint brushing
    x.strokeStyle = 'rgba(0,0,0,.75)'; x.lineWidth = 3; x.strokeRect(1.5, 1.5, w - 3, h - 3);
    x.strokeStyle = 'rgba(255,255,255,.07)'; x.lineWidth = 1; x.strokeRect(4, 4, w - 8, h - 8);
    x.fillStyle = 'rgba(0,0,0,.5)'; for (const [a, b] of [[16,16],[w-16,16],[16,h-16],[w-16,h-16]]) { x.beginPath(); x.arc(a, b, 3, 0, 7); x.fill(); }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry); return t;
}
function woodTex() {
  return canvasTex(2048, 1024, (x, w, h) => {
    x.fillStyle = '#6a3f22'; x.fillRect(0, 0, w, h);
    for (let i = 0; i < 520; i++) {
      const y = Math.random() * h, a = .03 + Math.random() * .09, wob = Math.random() * 6;
      x.strokeStyle = Math.random() < .5 ? `rgba(24,10,4,${a})` : `rgba(150,92,52,${a})`; x.lineWidth = .5 + Math.random() * 2.4;
      x.beginPath(); for (let X = 0; X <= w; X += 16) x.lineTo(X, y + Math.sin(X / 140 + wob) * 6 + Math.sin(X / 31 + wob * 2) * 1.4); x.stroke();
    }
    noisy(x, w, h, 6);
  }, true, ROOM);
}
const panelSurf = rep => surface(512, 512, (x, w, h) => {
  x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
  x.strokeStyle = '#000'; x.lineWidth = 5; x.strokeRect(0, 0, w, h);
  x.strokeStyle = '#bbb'; x.lineWidth = 2; x.strokeRect(9, 9, w - 18, h - 18);
  for (const [a, b] of [[16,16],[w-16,16],[16,h-16],[w-16,h-16]]) { x.fillStyle = '#777'; x.beginPath(); x.arc(a, b, 5, 0, 7); x.fill(); x.fillStyle = '#ddd'; x.beginPath(); x.arc(a, b, 2.5, 0, 7); x.fill(); }
}, { strength:3, repeat:rep, rough:(x, w, h) => smudges(x, w, h, 120, 60, 90) });
const brushed = surface(512, 512, (x, w, h) => { x.fillStyle = '#808080'; x.fillRect(0, 0, w, h); for (let i = 0; i < 900; i++) { const v = 100 + Math.random() * 60; x.fillStyle = `rgba(${v},${v},${v},.5)`; x.fillRect(0, Math.random() * h, w, Math.random() * 1.5); } },
  { strength:.6, repeat:[2, 2], rough:(x, w, h) => { smudges(x, w, h, 80, 40, 70); for (let i = 0; i < 500; i++) { const v = 60 + Math.random() * 70; x.fillStyle = `rgba(${v},${v},${v},.35)`; x.fillRect(0, Math.random() * h, w, 1); } } });
const retile = (t, r) => { const c = t.clone(); c.repeat.set(...r); return c; };   // same painted canvas, another tiling: paint once
const retileSurf = (S, r) => ({ normal:retile(S.normal, r), rough:S.rough && retile(S.rough, r) });
const P1 = panelSurf([1 / 1.15, 1 / .62]), P2 = retileSurf(P1, [6.5, 4]);
// Citadel executive deck, made sleek: dark walnut raised panels in brass-pinned frames
const panelShape = (x, w, h, tone) => {            // tone(level) -> fill; heights: seam 0, frame .6, field .35 rising to a raised centre .62
  x.fillStyle = tone(.6); x.fillRect(0, 0, w, h);
  const m = w * .09, n = 7;
  for (let k = 0; k <= n; k++) { const t = k / n, d = m + k * 3.2; x.fillStyle = tone(.33 + .29 * t * t); x.fillRect(d, d * h / w * .8 + m * (1 - h / w * .8), w - 2 * d, h - 2 * (d * h / w * .8 + m * (1 - h / w * .8))); }
  x.fillStyle = tone(0); x.fillRect(0, 0, w, 3); x.fillRect(0, h - 3, w, 3); x.fillRect(0, 0, 3, h); x.fillRect(w - 3, 0, 3, h);
};
function decoTex(rx, ry) {
  const t = canvasTex(512, 768, (x, w, h) => {
    panelShape(x, w, h, l => l === 0 ? '#6a2312' : `rgb(${58 + l * 46 | 0},${20 + l * 17 | 0},${12 + l * 9 | 0})`);
    x.globalCompositeOperation = 'overlay';
    for (let i = 0; i < 260; i++) { const X = Math.random() * w, a = .04 + Math.random() * .1, wob = Math.random() * 9;
      x.strokeStyle = Math.random() < .5 ? `rgba(0,0,0,${a})` : `rgba(255,200,150,${a})`; x.lineWidth = .5 + Math.random() * 2;
      x.beginPath(); for (let Y = 0; Y <= h; Y += 16) x.lineTo(X + Math.sin(Y / 90 + wob) * 5, Y); x.stroke(); }
    x.globalCompositeOperation = 'source-over'; noisy(x, w, h, 4);
  }, true, ROOM);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry); return t;
}
const decoSurf = rep => surface(512, 768, (x, w, h) => panelShape(x, w, h, l => { const v = l * 255 | 0; return `rgb(${v},${v},${v})`; }),
  { strength:3, repeat:rep, rough:(x, w, h) => smudges(x, w, h, 80, 50, 40) });
const D1 = decoSurf([1 / .5, 1 / .8]), D2 = retileSurf(D1, [12, 5]), deco = decoTex(1 / .5, 1 / .8);
const M = {
  panel: new THREE.MeshPhysicalMaterial({ map:deco, normalMap:D1.normal, roughnessMap:D1.rough, roughness:.8, metalness:0, clearcoat:.6, clearcoatRoughness:.22, envMapIntensity:.7 }),
  shellPanel: new THREE.MeshPhysicalMaterial({ map:retile(deco, [12, 5]), normalMap:D2.normal, roughnessMap:D2.rough, roughness:.8, metalness:0, clearcoat:.6, clearcoatRoughness:.22, envMapIntensity:.7, side:THREE.DoubleSide }),
  brass: new THREE.MeshStandardMaterial({ color:'#c39a52', roughness:.28, metalness:1 }),
  alu:   new THREE.MeshStandardMaterial({ color:'#7c8088', roughness:.75, roughnessMap:brushed.rough, normalMap:brushed.normal, normalScale:new THREE.Vector2(.4, .4), metalness:1 }),          // space-grey aluminium
  ti:    new THREE.MeshStandardMaterial({ color:'#5d6067', roughness:.42, metalness:1 }),
  chrome:new THREE.MeshStandardMaterial({ color:'#d6d9de', roughness:.08, metalness:1 }),
  glass: new THREE.MeshPhysicalMaterial({ color:'#ffffff', roughness:.12, metalness:0, transparent:true, opacity:.05, envMapIntensity:1.4, depthWrite:false }),
  floor: new THREE.MeshStandardMaterial({ roughness:.92, metalness:0, map:(() => { const t = canvasTex(1024, 1024, (x, w, h) => {
    x.fillStyle = '#4d0a0f'; x.fillRect(0, 0, w, h); noisy(x, w, h, 10);
    const runs = [                                         // each enters and leaves at matching edges, so the tile repeats
      [[0, 180], [380, 180], [440, 240], [760, 240], [820, 180], [1024, 180]],
      [[0, 210], [370, 210], [430, 270], [770, 270], [830, 210], [1024, 210]],
      [[0, 700], [200, 700], [260, 760], [1024, 760]].map(([a, b], k, arr) => k === arr.length - 1 ? [1024, 700] : [a, b]),
      [[600, 0], [600, 420], [660, 480], [660, 1024]].map(([a, b], k) => k === 3 ? [600, 1024] : [a, b]),
      [[630, 0], [630, 405], [690, 465], [690, 1024]].map(([a, b], k) => k === 3 ? [630, 1024] : [a, b]),
    ];
    x.lineJoin = 'miter'; x.lineCap = 'butt';
    for (const [col, lw] of [['#260407', 10], ['#b88a3e', 3.2]]) { x.strokeStyle = col; x.lineWidth = lw; runs.forEach(r => { x.beginPath(); r.forEach(([a, b], k) => k ? x.lineTo(a, b) : x.moveTo(a, b)); x.stroke(); }); }
    x.fillStyle = 'rgba(0,0,0,.18)'; x.fillRect(0, 380, w, 160);           // a darker crimson band
  });
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(2, 2.75); return t; })() }),
  warm:  new THREE.MeshBasicMaterial({ color:new THREE.Color('#ffcf99').multiplyScalar(3) }),
  leather: (() => { const L = surface(512, 512, (x, w, h) => { x.fillStyle = '#888'; x.fillRect(0, 0, w, h);
      for (let i = 0; i < 2600; i++) { const v = Math.random() * 255; x.fillStyle = `rgba(${v},${v},${v},.5)`; x.beginPath(); x.arc(Math.random() * w, Math.random() * h, 2 + Math.random() * 5, 0, 7); x.fill(); }
      for (let i = 0; i < 40; i++) { x.strokeStyle = 'rgba(30,30,30,.5)'; x.lineWidth = 2 + Math.random() * 4; x.beginPath(); const y = Math.random() * h; x.moveTo(0, y); x.bezierCurveTo(w * .3, y + 40 * (Math.random() - .5), w * .7, y + 40 * (Math.random() - .5), w, y); x.stroke(); } },
      { strength:2.5, repeat:[3, 3], rough:(x, w, h) => smudges(x, w, h, 95, 50, 80) });
    return new THREE.MeshPhysicalMaterial({ color:'#0e0e10', roughness:.9, roughnessMap:L.rough, normalMap:L.normal, clearcoat:.35, clearcoatRoughness:.45 }); })(),
  paper: new THREE.MeshStandardMaterial({ color:'#e9e5dc', roughness:.9 }),
};

await loaded(.42);
// ================= the cabin =================
const HW = .76, SPRING = 1.3, VAULT = 1.0;   // the desk runs wall to wall
function profile(u) {
  if (u < .2) return new THREE.Vector2(-HW, u / .2 * SPRING);
  if (u > .8) return new THREE.Vector2(HW, (1 - (u - .8) / .2) * SPRING);
  const a = Math.PI - (u - .2) / .6 * Math.PI;
  return new THREE.Vector2(HW * Math.cos(a), SPRING + VAULT * Math.sin(a));
}
class ProfileCurve extends THREE.Curve {
  constructor(z, inset = 0) { super(); this.z = z; this.inset = inset; }
  getPoint(u, t = new THREE.Vector3()) { const p = profile(u); return t.set(p.x * (1 - this.inset / HW), p.y > SPRING ? SPRING + (p.y - SPRING) * (1 - this.inset / VAULT) : p.y, this.z); }
}
const WIN = { x:0, y:1.47, w:1.34, h:1.34, z:-.71 };   // the porthole is the whole wall, sitting right on the desk   // the wall the desk is built into
{
  const outline = []; for (let i = 0; i <= 96; i++) outline.push(profile(i / 96));
  const wall = new THREE.Shape(outline); wall.holes.push(asHole(pill(WIN.w, WIN.h, WIN.x, WIN.y)));
  const wm = new THREE.Mesh(new THREE.ExtrudeGeometry(wall, { depth:.04, bevelEnabled:false, curveSegments:48 }), M.panel);
  wm.position.z = WIN.z - .04; wm.receiveShadow = true; scene.add(wm);

  // viewport: slim titanium frame, chrome inner lip, glass
  const ring = pill(WIN.w + .06, WIN.h + .06, WIN.x, WIN.y); ring.holes.push(asHole(pill(WIN.w, WIN.h, WIN.x, WIN.y)));
  const rm = new THREE.Mesh(new THREE.ExtrudeGeometry(ring, { depth:.14, bevelEnabled:true, bevelSize:.006, bevelThickness:.006, bevelSegments:2, curveSegments:64 }), M.ti);
  rm.position.z = WIN.z - .15; scene.add(rm);
  const lip = pill(WIN.w + .012, WIN.h + .012, WIN.x, WIN.y); lip.holes.push(asHole(pill(WIN.w, WIN.h, WIN.x, WIN.y)));
  const lm = new THREE.Mesh(new THREE.ExtrudeGeometry(lip, { depth:.01, bevelEnabled:false, curveSegments:64 }), M.chrome); lm.position.z = WIN.z - .004; scene.add(lm);
  const pane = new THREE.Mesh(new THREE.ShapeGeometry(pill(WIN.w, WIN.h, WIN.x, WIN.y), 48), M.glass); pane.position.z = WIN.z - .06; scene.add(pane);
  // a bolted bulkhead flange: the panelling stops at it, the way a real porthole is set into a wall
  { const R = WIN.h / 2, fl = new THREE.Shape(); fl.absarc(WIN.x, WIN.y, R + .085, 0, Math.PI * 2, false);
    const hole = new THREE.Path(); hole.absarc(WIN.x, WIN.y, R + .028, 0, Math.PI * 2, true); fl.holes.push(hole);
    const flm = new THREE.Mesh(new THREE.ExtrudeGeometry(fl, { depth:.012, bevelEnabled:true, bevelSize:.006, bevelThickness:.005, bevelSegments:3, curveSegments:96 }),
      new THREE.MeshStandardMaterial({ color:'#2a2520', metalness:.85, roughness:.38 }));
    flm.position.z = WIN.z - .004; flm.receiveShadow = true; scene.add(flm);
    for (const r of [R + .034, R + .08]) { const t = new THREE.Mesh(new THREE.TorusGeometry(r, .0035, 8, 128), M.brass); t.position.set(WIN.x, WIN.y, WIN.z + .013); scene.add(t); }
    const bolt = new THREE.CylinderGeometry(.009, .011, .008, 6);
    for (let k = 0; k < 20; k++) { const a = k / 20 * Math.PI * 2, b = new THREE.Mesh(bolt, M.brass);
      b.rotation.x = Math.PI / 2; b.position.set(WIN.x + Math.cos(a) * (R + .057), WIN.y + Math.sin(a) * (R + .057), WIN.z + .016); scene.add(b); } }

  // shell, ribs
  const shell = new THREE.Mesh(new ParametricGeometry((u, v, t) => { const p = profile(u); t.set(p.x, p.y, WIN.z + v * 4.2); }, 96, 24), M.shellPanel);
  shell.receiveShadow = true; scene.add(shell);
  for (const z of [WIN.z + .02, .5, 1.95]) {
    scene.add(new THREE.Mesh(new THREE.TubeGeometry(new ProfileCurve(z, .02), 140, .018, 10), M.brass));
    scene.add(new THREE.Mesh(new THREE.TubeGeometry(new ProfileCurve(z + .05, .012), 140, .006, 6), M.ti));
  }
  // warm coves where wall meets vault; a cool spine
  for (const sx of [-1, 1]) {
    const CY = SPRING + .3, CX = HW * Math.cos(Math.asin(.3 / VAULT));   // up in the vault, clear of the wall screens
    const cove = new THREE.Mesh(new THREE.BoxGeometry(.016, .016, 4.2), M.warm); cove.position.set(sx * (CX - .05), CY + .03, WIN.z + 2.1); scene.add(cove);
    const shade = new THREE.Mesh(new THREE.BoxGeometry(.07, .008, 4.2), M.ti); shade.position.set(sx * (CX - .06), CY + .01, WIN.z + 2.1); scene.add(shade);
  }
  // trim
  [[M.brass, 0, .018], [new THREE.MeshBasicMaterial({ color:new THREE.Color('#3f8cff').multiplyScalar(1.6) }), .022, .004]].forEach(([m, dy, th]) => {
    const back = new THREE.Mesh(new THREE.BoxGeometry(2 * HW, th, .008), m); back.position.set(0, .62 - dy, WIN.z + .003); scene.add(back);
    for (const sx of [-1, 1]) { const s = new THREE.Mesh(new THREE.BoxGeometry(.008, th, 4.2), m); s.position.set(sx * (HW - .003), .62 - dy, WIN.z + 2.1); scene.add(s); }
  });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(2 * HW, 4.4), M.floor); floor.rotation.x = -Math.PI/2; floor.position.z = WIN.z + 2.2; floor.receiveShadow = true; scene.add(floor);

}

// black marble, for the bust's plinth
const marble = canvasTex(256, 1024, (x, w, h) => {
  x.fillStyle = '#0c0b0d'; x.fillRect(0, 0, w, h); noisy(x, w, h, 8);
  for (let i = 0; i < 14; i++) { let X = Math.random() * w, Y = 0; x.strokeStyle = `rgba(220,215,210,${.15 + Math.random() * .35})`; x.lineWidth = .6 + Math.random() * 1.4; x.beginPath(); x.moveTo(X, Y);
    while (Y < h) { X += (Math.random() - .5) * 40; Y += 20 + Math.random() * 50; x.lineTo(X, Y); } x.stroke(); }
});
const M_marble = new THREE.MeshPhysicalMaterial({ map:marble, roughness:.18, clearcoat:1, clearcoatRoughness:.08, envMapIntensity:1 });

await loaded(.5);
// ================= space =================
{
  // stars plus a faint galactic band
  const N = 9000, pos = new Float32Array(N * 3), col = new Float32Array(N * 3);
  const bandN = new THREE.Vector3(.3, 1, .45).normalize();
  for (let i = 0; i < N; i++) {
    let v = new THREE.Vector3().randomDirection();
    if (i > N * .35) { v.addScaledVector(bandN, -v.dot(bandN) * (1 - Math.abs(THREE.MathUtils.randFloatSpread(1)) ** 3 * .25)).normalize(); }
    if (v.z > .15) v.z = -v.z;
    v.multiplyScalar(120); pos.set([v.x, v.y, v.z], i * 3);
    const b = i > N * .35 ? .16 + Math.random() * .25 : .35 + Math.random() ** 4 * 1.2, tint = Math.random();
    col.set([b * (tint > .8 ? 1 : .88), b * .92, b * (tint < .2 ? 1 : .86)], i * 3);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({ size:.22, vertexColors:true, depthWrite:false })));
}

const sunDir = new THREE.Vector3(1, .3, .4).normalize();
const EARTH_R = 7;
const earth = new THREE.Group(); earth.position.set(.9, -4.6, -14); earth.rotation.set(1.15, 0, .32); scene.add(earth);

// bake Earth once: albedo + land mask, then clouds + city lights, into equirect textures
const NOISE = /* glsl */`
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;} vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);} vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){ const vec2 C=vec2(1.0/6.0,1.0/3.0); const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy)); vec3 x0=v-i+dot(i,C.xxx); vec3 g=step(x0.yzx,x0.xyz); vec3 l=1.0-g; vec3 i1=min(g.xyz,l.zxy); vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx; vec3 x2=x0-i2+C.yyy; vec3 x3=x0-D.yyy; i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857; vec3 ns=n_*D.wyz-D.xzx; vec4 j=p-49.0*floor(p*ns.z*ns.z); vec4 x_=floor(j*ns.z); vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy; vec4 y=y_*ns.x+ns.yyyy; vec4 h=1.0-abs(x)-abs(y); vec4 b0=vec4(x.xy,y.xy); vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0; vec4 s1=floor(b1)*2.0+1.0; vec4 sh=-step(h,vec4(0.0)); vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy; vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x); vec3 p1=vec3(a0.zw,h.y); vec3 p2=vec3(a1.xy,h.z); vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3))); p0*=norm.x; p1*=norm.y; p2*=norm.z; p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0); m=m*m; return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3))); }
float fbm(vec3 p){ float s=0.0, a=0.5; for(int i=0;i<7;i++){ s+=a*snoise(p); p=p*2.03+vec3(1.7,9.2,3.1); a*=0.5; } return s; }
`;
function bake(frag, w = 2048, h = 1024) {
  const rt = new THREE.WebGLRenderTarget(w, h, { generateMipmaps:true, minFilter:THREE.LinearMipmapLinearFilter, magFilter:THREE.LinearFilter, wrapS:THREE.RepeatWrapping });
  const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    vertexShader:`varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.0,1.0); }`,
    fragmentShader: NOISE + `varying vec2 vUv;
      vec3 dirFromUv(vec2 uv){ float phi=uv.x*6.2831853; float th=(1.0-uv.y)*3.14159265; return vec3(-cos(phi)*sin(th), cos(th), sin(phi)*sin(th)); }
      void main(){ vec3 p=dirFromUv(vUv); ${frag} }`,
  }));
  const s = new THREE.Scene(); s.add(q); const cam = new THREE.Camera();
  renderer.setRenderTarget(rt); renderer.render(s, cam); renderer.setRenderTarget(null);
  q.geometry.dispose(); q.material.dispose(); return rt.texture;
}
const albedoTex = bake(`
  float n=fbm(p*1.7); float land=smoothstep(0.03,0.07,n); float dep=smoothstep(-0.4,0.05,n);
  vec3 ocean=mix(vec3(0.012,0.05,0.12),vec3(0.03,0.15,0.26),dep);
  float v=fbm(p*6.0+3.0); vec3 ground=mix(vec3(0.14,0.2,0.09),vec3(0.4,0.32,0.2),smoothstep(-0.2,0.4,v));
  ground=mix(ground,vec3(0.55,0.47,0.33),smoothstep(0.25,0.6,n));
  vec3 col=mix(ocean,ground,land); float ice=smoothstep(0.78,0.86,abs(p.y)+0.05*v); col=mix(col,vec3(0.85,0.9,0.95),ice);
  gl_FragColor=vec4(col, land*(1.0-ice));`);
const cloudTex = bake(`
  float c=smoothstep(0.2,0.72,fbm(p*2.6)+0.2*snoise(p*9.0));
  float city=smoothstep(0.62,0.8,fbm(p*38.0));
  gl_FragColor=vec4(c, city, 0.0, 1.0);`);

const earthMat = new THREE.ShaderMaterial({
  uniforms:{ sun:{ value:sunDir }, alb:{ value:albedoTex }, cl:{ value:cloudTex } },
  vertexShader:`varying vec2 vUv; varying vec3 vN; varying vec3 vW; void main(){ vUv=uv; vN=normalize(mat3(modelMatrix)*normal); vec4 w=modelMatrix*vec4(position,1.0); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`,
  fragmentShader:`uniform vec3 sun; uniform sampler2D alb; uniform sampler2D cl; varying vec2 vUv; varying vec3 vN; varying vec3 vW;
    void main(){ vec4 a=texture2D(alb,vUv); float land=a.a; vec3 N=normalize(vN); float l=dot(N,sun); float day=smoothstep(-0.12,0.3,l);
      vec3 V=normalize(cameraPosition-vW); vec3 H=normalize(sun+V);
      float spec=pow(max(dot(N,H),0.0),70.0)*(1.0-step(0.01,land))*day*0.7;
      vec3 lit=a.rgb*(0.02+0.95*max(l,0.0))+spec*vec3(1.0,0.95,0.85);
      float city=texture2D(cl,vUv).g*land*(1.0-smoothstep(-0.25,0.05,l)); lit+=city*vec3(1.0,0.66,0.32)*1.5;
      lit+=exp(-pow(l*6.0,2.0))*0.3*vec3(0.9,0.35,0.15);
      gl_FragColor=vec4(lit,1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
});
const earthMesh = new THREE.Mesh(new THREE.SphereGeometry(EARTH_R, 128, 72), earthMat); earth.add(earthMesh);
const cloudMat = new THREE.ShaderMaterial({
  transparent:true, depthWrite:false, uniforms:{ sun:{ value:sunDir }, cl:{ value:cloudTex } },
  vertexShader:`varying vec2 vUv; varying vec3 vN; void main(){ vUv=uv; vN=normalize(mat3(modelMatrix)*normal); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader:`uniform vec3 sun; uniform sampler2D cl; varying vec2 vUv; varying vec3 vN;
    void main(){ float c=texture2D(cl,vUv).r; float day=smoothstep(-0.1,0.35,dot(normalize(vN),sun));
      gl_FragColor=vec4(vec3(0.86)*(0.02+day), c*0.75*(0.15+0.85*day));
      #include <colorspace_fragment>
    }`,
});
const clouds = new THREE.Mesh(new THREE.SphereGeometry(EARTH_R * 1.006, 128, 72), cloudMat); earth.add(clouds);
earth.add(new THREE.Mesh(new THREE.SphereGeometry(EARTH_R * 1.045, 64, 40), new THREE.ShaderMaterial({
  transparent:true, depthWrite:false, side:THREE.BackSide, blending:THREE.AdditiveBlending, uniforms:{ sun:{ value:sunDir } },
  vertexShader:`varying vec3 vN; varying vec3 vW; void main(){ vN=normalize(mat3(modelMatrix)*normal); vec4 w=modelMatrix*vec4(position,1.0); vW=w.xyz; gl_Position=projectionMatrix*viewMatrix*w; }`,
  fragmentShader:`uniform vec3 sun; varying vec3 vN; varying vec3 vW;
    void main(){ vec3 V=normalize(cameraPosition-vW); float f=pow(1.0-abs(dot(normalize(vN),V)),3.0);
      float l=smoothstep(-0.3,0.5,dot(-normalize(vN),sun)); gl_FragColor=vec4(vec3(0.35,0.6,1.0)*f*1.6*l,1.0); }`,
})));
// the moon, far off
{
  const moon = new THREE.Mesh(new THREE.SphereGeometry(1.2, 48, 32), new THREE.ShaderMaterial({
    uniforms:{ sun:{ value:sunDir } },
    vertexShader:`varying vec3 vN; varying vec3 vO; void main(){ vO=normalize(position); vN=normalize(mat3(modelMatrix)*normal); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
    fragmentShader: NOISE + `uniform vec3 sun; varying vec3 vN; varying vec3 vO;
      void main(){ float n=fbm(vO*3.0); vec3 c=vec3(0.62,0.6,0.57)*(0.75+0.35*n); float l=max(dot(normalize(vN),sun),0.0);
        gl_FragColor=vec4(c*l*1.1,1.0);
        #include <colorspace_fragment>
      }`,
  }));
  moon.position.set(-16, 10, -70); scene.add(moon);
}

// WindBorne balloons drifting with the wind
const BALLOONS = matchMedia('(pointer: coarse)').matches ? 2200 : 3500, TRAIL = 16, balloons = [];
const bPos = new Float32Array(BALLOONS * 3), bGeom = new THREE.BufferGeometry(); bGeom.setAttribute('position', new THREE.BufferAttribute(bPos, 3));
const bDot = canvasTex(64, 64, (x) => { const g = x.createRadialGradient(32,32,0,32,32,32); g.addColorStop(0,'rgba(255,255,255,1)'); g.addColorStop(.25,'rgba(255,225,190,.9)'); g.addColorStop(1,'rgba(255,190,120,0)'); x.fillStyle = g; x.fillRect(0,0,64,64); });
const bPts = new THREE.Points(bGeom, new THREE.PointsMaterial({ size:.09, map:bDot, transparent:true, depthWrite:false, blending:THREE.AdditiveBlending }));
bPts.frustumCulled = false; earthMesh.add(bPts);   // positions move every tick: a bounding sphere taken at load would cull them all
const trailPos = new Float32Array(BALLOONS * (TRAIL - 1) * 6), trailCol = new Float32Array(BALLOONS * (TRAIL - 1) * 6);
const tGeom = new THREE.BufferGeometry(); tGeom.setAttribute('position', new THREE.BufferAttribute(trailPos, 3)); tGeom.setAttribute('color', new THREE.BufferAttribute(trailCol, 3));
const bTrails = new THREE.LineSegments(tGeom, new THREE.LineBasicMaterial({ vertexColors:true, transparent:true, blending:THREE.AdditiveBlending, depthWrite:false }));
bTrails.frustumCulled = false; earthMesh.add(bTrails);
const latlon = (lat, lon, r, v = new THREE.Vector3()) => v.set(r * Math.cos(lat) * Math.cos(lon), r * Math.sin(lat), r * Math.cos(lat) * Math.sin(lon));
// The wind, rad/s along longitude (u) and latitude (v): westerly jets at mid-latitudes that meander as
// Rossby waves drifting east, easterly trades in the tropics, polar easterlies. Each balloon flies its
// own altitude, so it rides a stronger or weaker, sometimes reversed, layer (stratospheric easterlies).
// weather systems ride the jet: lows spin one way, highs the other (and the sense flips across the equator)
const VORTEX = Array.from({ length:14 }, (_, i) => { const sg = i % 2 ? 1 : -1, low = Math.random() < .6;
  return { lat:sg * (.45 + Math.random() * .5), lon:Math.random() * 6.283, r:.12 + Math.random() * .14, s:sg * (low ? 1 : -.6) * (.07 + Math.random() * .06), v:.02 + Math.random() * .03 }; });
function wind(lat, lon, t, alt) {
  const L = lat * 180 / Math.PI, a = Math.abs(L), sg = Math.sign(L) || 1;
  const jetLat = 45 + 7 * Math.sin(lon * 4 + t * .03 + sg) + 4 * Math.sin(lon * 7 - t * .05);
  const jet = Math.exp(-(((a - jetLat) / 11) ** 2));
  let u = .06 * jet + .012 * Math.exp(-(((a - 30) / 25) ** 2)) - .022 * Math.exp(-((a / 13) ** 2)) - .01 * Math.exp(-(((a - 75) / 8) ** 2));
  u = u * (.55 + .7 * alt) - (alt > .8 && a < 22 ? .028 : 0);
  let v = sg * .03 * jet * Math.cos(lon * 5 - t * .04 + alt * 2) + .006 * Math.sin(lon * 9 + lat * 6 + t * .07) * (1 - .5 * jet);
  v += .004 * Math.sin(lon * 3 - lat * 11 - t * .09);
  for (const w of VORTEX) {
    let dx = lon - w.lon - w.v * t; dx -= 6.283 * Math.round(dx / 6.283); dx *= Math.cos(lat);
    const dy = lat - w.lat, d2 = dx * dx + dy * dy; if (d2 > 9 * w.r * w.r) continue;
    const k = w.s * Math.exp(-d2 / (w.r * w.r)) / w.r * (.7 + .5 * alt);
    u += -dy * k; v += dx * k;
  }
  return [u * 1.6, v * 1.6];
}
for (let i = 0; i < BALLOONS; i++) {
  const lat = Math.asin(Math.random() * 1.7 - .85) * (.85 + .15 * Math.random());
  balloons.push({ lat, lon:Math.random() * Math.PI * 2, alt:Math.random(), hist:[], head:new THREE.Vector3() });
}
const R_B = EARTH_R * 1.012, SAMPLE = .35;
let windT = 0, trailClock = 0;
function drift(b, dt) {
  const [u, v] = wind(b.lat, b.lon, windT, b.alt);
  b.lon += u * dt / Math.max(.3, Math.cos(b.lat));
  b.lat = THREE.MathUtils.clamp(b.lat + v * dt, -1.45, 1.45);
}
// warm up: let every balloon fly for a while so the trails exist from the first frame
for (const b of balloons) for (let k = 0; k < TRAIL; k++) { drift(b, SAMPLE); b.hist.push(latlon(b.lat, b.lon, R_B)); }
const FADE = Array.from({ length:TRAIL }, (_, k) => (k / TRAIL) ** 2 * .42);
function writeTrails(i, b) {
  const h = b.hist;
  for (let k = 0; k < TRAIL - 1; k++) {
    const a = h[k + 1], c = k + 2 < TRAIL ? h[k + 2] : b.head, o = (i * (TRAIL - 1) + k) * 6;
    trailPos[o] = a.x; trailPos[o + 1] = a.y; trailPos[o + 2] = a.z; trailPos[o + 3] = c.x; trailPos[o + 4] = c.y; trailPos[o + 5] = c.z;
    const f0 = FADE[k], f1 = FADE[k + 1]; trailCol[o] = f0; trailCol[o + 1] = f0 * .82; trailCol[o + 2] = f0 * .6; trailCol[o + 3] = f1; trailCol[o + 4] = f1 * .82; trailCol[o + 5] = f1 * .6;
  }
}
let bPhase = 0;
function updateBalloons(dt) {                                  // a third of the fleet steps each frame (3× the time): drift is slow, nobody sees the stagger
  dt = Math.min(dt, .1); windT += dt; trailClock += dt;
  const sample = trailClock >= SAMPLE; if (sample) trailClock = 0;
  bPhase = (bPhase + 1) % 3;
  for (let i = 0; i < BALLOONS; i++) {
    const b = balloons[i];
    if (i % 3 === bPhase) { drift(b, dt * 3); latlon(b.lat, b.lon, R_B, b.head); bPos[i * 3] = b.head.x; bPos[i * 3 + 1] = b.head.y; bPos[i * 3 + 2] = b.head.z; }
    if (sample) { b.hist.push(b.hist.shift().copy(b.head)); writeTrails(i, b); }
    else if (i % 3 === bPhase) { const p = b.hist[TRAIL - 1], o = (i * (TRAIL - 1) + TRAIL - 2) * 6; trailPos[o] = p.x; trailPos[o + 1] = p.y; trailPos[o + 2] = p.z; trailPos[o + 3] = b.head.x; trailPos[o + 4] = b.head.y; trailPos[o + 5] = b.head.z; }
  }
  bGeom.attributes.position.needsUpdate = tGeom.attributes.position.needsUpdate = true;
  if (sample) tGeom.attributes.color.needsUpdate = true;
}
balloons.forEach((b, i) => { b.head.copy(b.hist[TRAIL - 1]); writeTrails(i, b); }); updateBalloons(0); tGeom.attributes.color.needsUpdate = true;

// ================= light =================
scene.add(new THREE.HemisphereLight('#8d9ab3', '#120d0a', .18));
const earthlight = new THREE.DirectionalLight('#cddcff', 2.1);
earthlight.position.set(-.3, 2.6, -2.8); earthlight.target.position.set(0, .75, -.25);
earthlight.castShadow = true; earthlight.shadow.mapSize.set(2048, 2048);
Object.assign(earthlight.shadow.camera, { left:-1.1, right:1.1, top:1.1, bottom:-1.1, near:.5, far:6 });
earthlight.shadow.bias = -.0004; earthlight.shadow.normalBias = .01; earthlight.shadow.radius = 5;
scene.add(earthlight, earthlight.target);
const lamp = new THREE.PointLight('#ffbf86', .9, 2.6, 1.8); lamp.position.set(-.9, 1.5, .3); scene.add(lamp);
for (const sx of [-1, 1]) { const c = new THREE.PointLight('#ffb070', .55, 3, 1.8); c.position.set(sx * (HW - .3), 1.9, .35); scene.add(c); }

// ================= the desk =================
const DESK_Y = .75;
{
  const shell = new THREE.Mesh(new RoundedBoxGeometry(2 * HW, .05, .78, 6, .02), M.alu);
  shell.position.set(0, DESK_Y - .033, -.34); shell.castShadow = shell.receiveShadow = true; scene.add(shell);
  const wt = woodTex(); const wn = surface(1024, 512, (x, w, h) => x.drawImage(wt.userData.c, 0, 0, w, h), { strength:1.2, rough:(x, w, h) => smudges(x, w, h, 165, 50, 70) });
  const top = new THREE.Mesh(new RoundedBoxGeometry(2 * HW, .014, .7, 4, .006), new THREE.MeshPhysicalMaterial({ map:wt, normalMap:wn.normal, normalScale:new THREE.Vector2(.5, .5), roughness:1, roughnessMap:wn.rough, clearcoat:.15, clearcoatRoughness:.5, envMapIntensity:.12, specularIntensity:.25 }));
  top.position.set(0, DESK_Y - .007, -.34); top.receiveShadow = true; scene.add(top);
  const under = new THREE.Mesh(new THREE.BoxGeometry(1.3, .004, .004), M.warm); under.position.set(0, DESK_Y - .06, .04); scene.add(under);
}

// where you sit, on a phone held upright and at a desk
const VIEW = { phone:{ eye:[.05, 1.28, .7], aim:[.05, 1.1, -.6], fov:() => 60 }, desk:{ eye:[0, 1.17, .53], aim:[0, .92, -.75], fov:a => THREE.MathUtils.clamp(50 * (1.6 / a) ** .35, 42, 56) } };
// the room is built: show it behind the loading bar, a still that fills in as the props are made
function previewRoom() {
  const w = innerWidth, h = innerHeight, v = w < h * .95 ? VIEW.phone : VIEW.desk;
  renderer.setSize(w, h, false); composer.setPixelRatio(dpr); composer.setSize(w, h);
  camera.aspect = w / h; camera.fov = v.fov(camera.aspect); camera.updateProjectionMatrix(); camera.position.set(...v.eye); camera.lookAt(...v.aim);
  renderer.shadowMap.needsUpdate = true; composer.render(); boot.classList.add('room');
}
previewRoom(); await loaded(.6);
// ================= props =================
const props = [];
function addProp(p) { p.base = p.group.position.clone(); p.lift = 0; p.group.traverse(m => m.userData.prop = p); props.push(p); scene.add(p.group); return p; }

// --- the projector: a glass inlay in the desk, and the hologram it throws ---
const byId = id => PROJECTS.find(p => p.id === id);
const pname = p => p[lang].name || p.name;
const HOLO = { w:.38, h:.22, lift:.04 };
const holoState = { id:null, shown:null, flick:0, k:0, from:null, to:null };
const holoTex = canvasTex(1024, 628, (x, w, h) => {
  x.clearRect(0, 0, w, h);
  const p = holoState.shown && byId(holoState.shown), mono = `ui-monospace, "JetBrains Mono", monospace, ${CJK}`, sans = `system-ui, "Inter", sans-serif, ${CJK}`;
  x.textBaseline = 'alphabetic';
  if (!p) {                                                     // the welcome screen: hello, world, typed out
    const lines = L().holoHello(coarse); let n = holoState.typed ?? 1e9, y = 0;
    x.font = `500 28px ${mono}`; x.fillStyle = 'rgba(255,255,255,.6)'; x.fillText(L().holoHead, 60, 84);
    x.fillStyle = 'rgba(255,255,255,.3)'; x.fillRect(60, 104, w - 120, 2);
    lines.forEach((ln, i) => {
      const big = i === 0, shown = ln.slice(0, Math.max(0, n)); n -= ln.length;
      x.font = big ? `500 64px ${mono}` : ln.startsWith('>') ? `400 40px ${mono}` : `36px ${sans}`;   // prompt lines stay terminal x.fillStyle = big ? '#fff' : 'rgba(255,255,255,.82)';
      y = big ? 200 : 290 + (i - 1) * 54; x.fillText(shown, 60, y);
      if (shown.length < ln.length || (i === lines.length - 1 && n >= 0)) {
        if (shown.length < ln.length || holoState.caret) { const cx = 60 + x.measureText(shown).width + 6; x.fillStyle = '#fff'; x.fillRect(cx, y - (big ? 50 : 30), big ? 30 : 16, big ? 58 : 36); }
        n = -1e9;
      }
    });
  } else {
    x.font = `500 32px ${mono}`; x.fillStyle = 'rgba(255,255,255,.55)'; x.fillText(L().tagProjects, 60, 120);
    x.font = `600 128px ${sans}`; x.fillStyle = '#fff'; x.fillText(pname(p), 54, 260);
    x.fillStyle = 'rgba(255,255,255,.8)';                      // the tagline shrinks to fit, then wraps onto a second line
    const tag = p[lang].tag || '', room = w - 120; let size = 40; x.font = `${size}px ${sans}`;
    while (x.measureText(tag).width > room && size > 30) x.font = `${size -= 2}px ${sans}`;
    if (x.measureText(tag).width <= room) x.fillText(tag, 60, 340);
    else {
      const words = /\s/.test(tag) ? tag.split(/(?<=\s)/) : [...tag]; let line = '', y = 330;
      for (const wd of words) { if (line && x.measureText(line + wd).width > room) { x.fillText(line.trimEnd(), 60, y); line = ''; y += size * 1.25; } line += wd; }
      x.fillText(line.trimEnd(), 60, y);
    }
  }
});
const holoU = { tint:{ value:HOLO_C }, map:{ value:holoTex }, time:{ value:0 }, flick:{ value:0 }, glow:{ value:.55 }, fade:{ value:1 } };
function emitter(r = .05) {
  // a faceted titanium plinth, a brass collar round a glowing aperture, three field prongs leaning in over it
  const g = new THREE.Group(), dark = new THREE.MeshStandardMaterial({ color:'#1a1c20', metalness:.85, roughness:.35, flatShading:true });
  const glow = new THREE.MeshBasicMaterial({ color:HOLO_C.clone().multiplyScalar(2.4) });
  const lensTex = canvasTex(256, 256, (x, w, h) => {
    x.fillStyle = '#040506'; x.fillRect(0, 0, w, h);
    const r = x.createRadialGradient(w/2, h/2, 2, w/2, h/2, w/2); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(.25, 'rgba(255,255,255,.5)'); r.addColorStop(.6, 'rgba(255,255,255,.06)'); r.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = r; x.fillRect(0, 0, w, h);
    x.strokeStyle = 'rgba(255,255,255,.4)'; x.lineWidth = 3; for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2; x.beginPath(); x.moveTo(w/2 + Math.cos(a) * w * .16, h/2 + Math.sin(a) * h * .16); x.lineTo(w/2 + Math.cos(a + .5) * w * .46, h/2 + Math.sin(a + .5) * h * .46); x.stroke(); }   // iris blades
  });
  const H = .014;
  const base = new THREE.Mesh(new THREE.CylinderGeometry(.036, .05, H, 8), dark); base.position.y = H / 2; base.rotation.y = Math.PI / 8; g.add(base);
  for (let k = 0; k < 8; k += 2) {                                                     // light slits on alternate facets
    const a = k / 8 * Math.PI * 2, sl = new THREE.Mesh(new THREE.BoxGeometry(.016, .0018, .001), glow);
    sl.position.set(Math.sin(a) * .0436, H * .45, Math.cos(a) * .0436); sl.rotation.y = a; sl.rotation.x = -.86; g.add(sl);
  }
  const collar = new THREE.Mesh(new THREE.TorusGeometry(.031, .0035, 10, 48), M.brass); collar.rotation.x = Math.PI / 2; collar.position.y = H; g.add(collar);
  const lens = new THREE.Mesh(new THREE.CircleGeometry(.029, 48), new THREE.MeshPhysicalMaterial({ color:'#050505', emissive:HOLO_C, emissiveMap:lensTex, emissiveIntensity:1.6, roughness:.05, clearcoat:1 }));
  lens.rotation.x = -Math.PI / 2; lens.position.y = H - .001; g.add(lens);
  for (let k = 0; k < 3; k++) {                                                        // field prongs
    const a = k / 3 * Math.PI * 2 + Math.PI / 6, arm = new THREE.Group(); arm.position.set(Math.sin(a) * .041, H, Math.cos(a) * .041); arm.rotation.y = a;
    const pr = new THREE.Mesh(new THREE.CylinderGeometry(.0016, .0034, .03, 6), dark); pr.position.y = .015; arm.add(pr);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(.0028, 10, 8), glow); tip.position.y = .031; arm.add(tip);
    arm.rotation.x = -.32; g.add(arm);
  }
  g.scale.setScalar(r / .05); return g;
}
const projector = (() => {
  const g = new THREE.Group(); g.add(emitter(.04));
  // the beam and the plane
  const beam = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
    transparent:true, depthWrite:false, blending:THREE.AdditiveBlending, side:THREE.DoubleSide, uniforms:holoU,
    vertexShader:`varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
    fragmentShader:`uniform vec3 tint; uniform float time; uniform float glow; uniform float fade; varying vec2 vUv;
      void main(){ float x=abs(vUv.x-0.5)*2.0; float streak=0.6+0.4*sin(vUv.x*90.0+time*2.0)*sin(vUv.x*37.0-time);
        float a=(1.0-vUv.y)*(1.0-x*x)*streak*0.22*glow*fade; gl_FragColor=vec4(tint*a,1.0); }`,
  }));
  { const pos = beam.geometry.attributes.position; for (let i = 0; i < pos.count; i++) if (pos.getY(i) < 0) pos.setX(i, pos.getX(i) * .2); }   // a fan out of the lens
  g.add(beam);
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
    transparent:true, depthWrite:false, blending:THREE.AdditiveBlending, side:THREE.DoubleSide, uniforms:holoU,
    vertexShader:`varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
    fragmentShader:`uniform vec3 tint; uniform sampler2D map; uniform float time; uniform float flick; uniform float glow; uniform float fade; varying vec2 vUv;
      float h(float n){ return fract(sin(n)*43758.5453); }
      void main(){ vec2 uv=vUv; float band=floor(uv.y*60.0); float tear=step(0.985-flick*0.2,h(band+floor(time*14.0)));
        uv.x+=tear*(h(band*3.1+time)-0.5)*0.03*(0.3+flick);
        vec4 c=texture2D(map,uv); float lum=max(c.r,max(c.g,c.b))*c.a;
        float scan=0.78+0.22*sin(vUv.y*420.0-time*6.0); float roll=0.9+0.1*smoothstep(0.0,0.08,abs(fract(vUv.y-time*0.15)-0.5));
        float edge=smoothstep(0.0,0.045,vUv.x)*smoothstep(0.0,0.045,1.0-vUv.x)*smoothstep(0.0,0.07,vUv.y)*smoothstep(0.0,0.07,1.0-vUv.y);   // light, no frame: it fades out at the edges
        float on=glow*(1.0-flick*0.6*h(floor(time*30.0)))*fade;
        vec3 col=mix(tint*lum, vec3(lum), pow(lum,3.0)*0.45)*scan*roll*1.6 + tint*0.04*(1.0-vUv.y);
        gl_FragColor=vec4(col*edge*on,1.0); }`,
  }));
  g.add(plane);
  const backing = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({   // a soft haze behind the light so it reads against Earth's clouds, no hard edge
    transparent:true, depthWrite:false, uniforms:{ fade:holoU.fade },
    vertexShader:`varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
    fragmentShader:`uniform float fade; varying vec2 vUv; void main(){ vec2 d=abs(vUv-0.5)*2.0; float k=smoothstep(1.0,0.72,d.x)*smoothstep(1.0,0.66,d.y); gl_FragColor=vec4(0.008,0.024,0.04,0.9*k*fade); }`,
  }));
  backing.position.z = -.003; backing.renderOrder = -1; g.add(backing);
  g.userData = { plane, beam, backing };
  const p = addProp({ id:'projector', group:g, kind:'projector', tagKey:'tagProjects', anchorY:HOLO.lift + HOLO.h + .03, noLift:true });
  p.hit = plane; return g;
})();
function sizeHolo(w, h) {
  const { plane, beam, backing } = projector.userData;
  plane.scale.set(w, h, 1); plane.position.y = HOLO.lift + h / 2;
  backing.scale.set(w * 1.28, h * 1.42, 1); backing.position.y = plane.position.y;
  beam.scale.set(w, HOLO.lift, 1); beam.position.y = HOLO.lift / 2;
}
sizeHolo(HOLO.w, HOLO.h);
function holoType() {                                          // type the welcome in, then let the caret blink
  clearInterval(holoState.typer); holoState.typed = 0; const total = L().holoHello(coarse).join('').length;
  holoState.typer = setInterval(() => { if (holoState.shown) return; holoState.typed += 1; redraw(holoTex); if (holoState.typed >= total) { clearInterval(holoState.typer); holoState.typed = 1e9; } }, 38);
}
setInterval(() => { holoState.caret = !holoState.caret; if (!holoState.shown && holoState.typed >= 1e9) redraw(holoTex); }, 530);
setTimeout(holoType, 1600);
function holoShow(id) {
  if (holoState.id === id) return; holoState.id = id; holoState.flick = 1;
  clearTimeout(holoState.timer); holoState.timer = setTimeout(() => { holoState.shown = holoState.id; redraw(holoTex); }, 90);
  if (!id) holoType();
}

// --- window → WindBorne ---
{
  const g = new THREE.Group();
  g.add(new THREE.Mesh(new THREE.ShapeGeometry(pill(WIN.w, WIN.h, 0, 0), 24), new THREE.MeshBasicMaterial({ transparent:true, opacity:0, depthWrite:false })));
  g.position.set(WIN.x, WIN.y, WIN.z - .02);
  addProp({ id:'windborne', group:g, kind:'project', tag:'WINDBORNE · 2023—', anchorY:-.18, tagX:0, noLift:true });
}

let shodanFlicker = () => {};
await loaded(.68);
// --- SHODAN: WindBorne's AI teammate, named for System Shock's AI; her face on a green screen set into the wall, as on the Citadel executive deck (homage, © Nightdive Studios) ---
{
  const S = .56;                                                                     // a plain square screen, set flush into the wall
  // a housing built into the wall: thick dark-metal bezel standing proud of the panelling, brass lip, the picture set back behind glass
  const g = new THREE.Group(), dark = new THREE.MeshStandardMaterial({ color:'#141317', roughness:.38, metalness:.75 });
  const B = .042, D = .036, O = S + 2 * B;                                         // bezel width, depth off the wall, outer size
  for (const [w, h, x, y] of [[O, B, 0, (S + B) / 2], [O, B, 0, -(S + B) / 2], [B, S, (S + B) / 2, 0], [B, S, -(S + B) / 2, 0]]) {
    const f = new THREE.Mesh(new RoundedBoxGeometry(w, h, D, 2, .006), dark); f.position.set(x, y, D / 2); f.castShadow = f.receiveShadow = true; g.add(f);
  }
  const well = new THREE.Mesh(new THREE.BoxGeometry(S, S, .002), new THREE.MeshStandardMaterial({ color:'#040605', roughness:.9 })); well.position.z = .006; g.add(well);
  for (const [w, h, x, y] of [[S + .008, .004, 0, S / 2 + .002], [S + .008, .004, 0, -S / 2 - .002], [.004, S + .008, S / 2 + .002, 0], [.004, S + .008, -S / 2 - .002, 0]]) {
    const r = new THREE.Mesh(new THREE.BoxGeometry(w, h, .004), M.brass); r.position.set(x, y, D - .002); g.add(r);
  }
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(S, S), new THREE.MeshPhysicalMaterial({ color:'#ffffff', roughness:.06, metalness:0, transparent:true, opacity:.07, envMapIntensity:1.2, depthWrite:false }));
  glass.position.z = D - .008; g.add(glass);
  // SHODAN's face from the System Shock remake (© Nightdive Studios, credited on the screen and in its card), its LED grid filtered out, glowing on the panel
  const mono = `ui-monospace, "JetBrains Mono", "DejaVu Sans Mono", monospace, ${CJK}`, log = [];
  const G = a => `rgba(90,255,120,${a})`;
  const face = await ASSET.shodan;
  const bloom = document.createElement('canvas'); bloom.width = bloom.height = 512;
  { const b = bloom.getContext('2d'); b.filter = 'blur(10px)'; b.drawImage(face, 0, 0, 512, 512); }
  const tex = canvasTex(1024, 1024, (x, w, h) => {
    x.globalCompositeOperation = 'source-over'; x.fillStyle = '#010a03'; x.fillRect(0, 0, w, h);
    x.drawImage(face, 0, 0, 1024, 1024);
    x.globalCompositeOperation = 'lighter'; x.globalAlpha = .35; x.drawImage(bloom, 0, 0, 1024, 1024);
    x.globalCompositeOperation = 'source-over'; x.globalAlpha = 1;
    const fade = x.createLinearGradient(0, 860, 0, 940); fade.addColorStop(0, 'rgba(1,10,3,0)'); fade.addColorStop(1, 'rgba(1,10,3,.92)'); x.fillStyle = fade; x.fillRect(0, 860, w, h - 860);
    x.textAlign = 'center'; x.textBaseline = 'top'; x.font = `400 28px ${mono}`; x.fillStyle = G(.8); x.fillText(log.at(-1) || '', 512, 940);
    x.font = `400 19px ${mono}`; x.fillStyle = G(.38); x.fillText(L().shodanPlaque2, 512, 984);   // the credit, etched into the screen
  });
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(S, S), new THREE.MeshBasicMaterial({ map:tex, toneMapped:false })); screen.position.z = .008; g.add(screen);
  const spill = new THREE.PointLight('#5dff7c', .18, 1.2, 2); spill.position.set(0, 0, .06); g.add(spill);
  g.position.set(HW - .003, 1.16, WIN.z + O / 2 + .08); g.rotation.y = -Math.PI / 2;   // flush in the right wall, just clear of the corner rib
  let k = 0;
  const tick = () => { const lines = L().shodanLog, d = new Date(); log.push(`${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}Z  ${lines[k++ % lines.length]}`); if (log.length > 20) log.shift(); };
  for (let i = 0; i < 7; i++) tick(); setInterval(() => { tick(); redraw(tex); }, 3200); addEventListener('langchange', () => redraw(tex));
  shodanFlicker = t => screen.material.color.setScalar(.92 + .08 * Math.sin(t * 19) * Math.sin(t * 2.7) + .06 * Math.sin(t * 1.3));   // flicker and breathe without repainting the canvas
  addProp({ id:'shodan', group:g, kind:'project', tag:'SHODAN · 2026', anchorY:.29, noLift:true });
}

// --- the orb → glitch: its real shader, floating over the desk ---
{ const pad = emitter(.045); pad.position.set(.01, DESK_Y, -.36); scene.add(pad); }   // glitch's pad, in front of you
const glitch = glitchOrb(.13);
const orb = (() => {
  const g = new THREE.Group(), plane = glitch.mesh; plane.renderOrder = 5;
  g.add(plane);
  g.add(new THREE.Mesh(new THREE.SphereGeometry(.045, 12, 8), new THREE.MeshBasicMaterial({ transparent:true, opacity:0, depthWrite:false })));
  const light = new THREE.PointLight('#8fdcff', .35, .38, 2); g.add(light);
  g.position.set(.01, DESK_Y + .1, -.36);   // risen out of its pad
  addProp({ id:'glitch', group:g, kind:'project', tag:'GLITCH · 2026', anchorY:.07 });
  g.userData.plane = plane; g.userData.light = light; return g;
})();

// --- Ganbei: the glass; and the Yoichi bottle ---
{
  const g = fromGLB('glass', { glass:glassMat(), liquid:whisky(), ice0:iceMat(), ice1:iceMat() });
  g.position.set(.17, DESK_Y, -.11);
  addProp({ id:'ganbei', group:g, kind:'project', tag:'GANBEI · 2026', anchorY:.11 });
}
{
  // the real Yoichi label and neck seal, lifted from Nikka's product shot (© The Nikka Whisky Distilling Co.)
  const tl = new THREE.TextureLoader(), [label, neck] = ['yoichi_label.webp', 'yoichi_neck.webp'].map(f => { const t = tl.load(f); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; });
  const g = fromGLB('bottle', { glass:glassMat({ color:'#f2efe4', thickness:.004 }), liquid:whisky({ color:'#8a4a12' }),
    cap:new THREE.MeshPhysicalMaterial({ color:'#16294d', roughness:.38, metalness:.35, clearcoat:.6, clearcoatRoughness:.3 }),
    label:new THREE.MeshStandardMaterial({ map:label, color:'#d6cfc2', roughness:.85 }),
    necklabel:new THREE.MeshPhysicalMaterial({ map:neck, roughness:.45, metalness:.2, clearcoat:.4 }) });
  g.position.set(-.36, DESK_Y, -.6); g.rotation.y = .35;
  addProp({ id:'yoichi', group:g, kind:'personal', caption:() => L().yoichi, anchorY:.32 });
}

// --- Frame Rate: the ticket stub ---
{
  const tex = canvasTex(640, 300, (x, w, h) => {
    x.fillStyle = '#e9dcc3'; x.fillRect(0, 0, w, h); noisy(x, w, h, 10);
    x.strokeStyle = '#a0412d'; x.lineWidth = 4; x.setLineDash([10, 8]); x.beginPath(); x.moveTo(470, 0); x.lineTo(470, h); x.stroke(); x.setLineDash([]);
    x.fillStyle = '#a0412d'; x.font = '700 64px Inter, "DejaVu Sans", sans-serif'; x.fillText('ADMIT 4', 40, 110);
    x.fillStyle = '#3b2b22'; x.font = '600 30px ui-monospace, monospace'; x.fillText('FRAME RATE · MOVIE NIGHT', 40, 170);
    x.font = '24px ui-monospace, monospace'; x.fillText('RANKED CHOICE · NO REFUNDS', 40, 214);
    x.save(); x.translate(560, 150); x.rotate(-Math.PI/2); x.font = '700 28px ui-monospace, monospace'; x.textAlign = 'center'; x.fillText('Nº 0425', 0, 10); x.restore();
  });
  const g = new THREE.Group(); const edge = new THREE.MeshStandardMaterial({ color:'#d9ccb3' });
  const t = new THREE.Mesh(new THREE.BoxGeometry(.13, .0012, .061), [edge, edge, new THREE.MeshStandardMaterial({ map:tex, roughness:.9 }), edge, edge, edge]); t.position.y = .0008; g.add(t);
  g.position.set(.29, DESK_Y, -.07); g.rotation.y = -.35;
  addProp({ id:'framerate', group:g, kind:'project', tag:'FRAME RATE · 2025', anchorY:.035 });
}

// --- Mandopop: the little radio ---
let radioTex;
{
  const words = ['电脑 diànnǎo · computer', '干杯 gānbēi · cheers', '猫 māo · cat', '太空 tàikōng · outer space', '气球 qìqiú · balloon', '你好 nǐ hǎo · hello'];
  radioTex = canvasTex(512, 128, (x, w, h) => {
    x.fillStyle = '#0b0703'; x.fillRect(0, 0, w, h);
    const t = performance.now() / 1000, i = Math.floor(t / 2.6) % words.length, k = (t % 2.6) / 2.6;
    x.globalAlpha = Math.min(1, k * 6, (1 - k) * 6); x.fillStyle = '#ffcf8a'; x.textBaseline = 'middle';
    x.font = '44px "Noto Sans CJK SC", "Noto Sans CJK TC", "PingFang SC", sans-serif'; x.fillText(words[i], 24, h / 2 + 2); x.globalAlpha = 1;
  });
  const g = fromGLB('radio', { body:M.alu, grille:new THREE.MeshStandardMaterial({ color:'#202226', roughness:.45, metalness:.8 }),
    display:new THREE.MeshBasicMaterial({ map:radioTex, toneMapped:false }), knob:M.chrome, knob2:M.chrome, antenna:M.chrome,
    feet:new THREE.MeshStandardMaterial({ color:'#111', roughness:.9 }) });
  g.position.set(-.6, DESK_Y, -.63); g.rotation.y = .55;
  addProp({ id:'mandopop', group:g, kind:'project', tag:'MANDOPOP · 2026', anchorY:.13 });
}

// --- the Seiko, on San Francisco time ---
let watchTex;
setTimeout(() => { redraw(watchTex); setInterval(() => redraw(watchTex), 60000); }, 60000 - Date.now() % 60000);   // on the minute
let sfAt = -1, sfDate;   // time-zone formatting is slow; once a second is plenty
const sfNow = () => { const s = Date.now() / 1000 | 0; if (s !== sfAt) { sfAt = s; sfDate = new Date(new Date().toLocaleString('en-US', { timeZone:'America/Los_Angeles' })); } return new Date(sfDate); };
{
  watchTex = canvasTex(256, 320, (x, w, h) => {
    const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#c0141e'); g.addColorStop(1, '#6d070c'); x.fillStyle = g; x.fillRect(0, 0, w, h);
    x.fillStyle = '#f3e7d0'; x.font = '600 22px Georgia, serif'; x.textAlign = 'center'; x.fillText('SEIKO', w/2, 70);
    for (let i = 0; i < 12; i++) { x.save(); x.translate(w/2, h/2); x.rotate(i / 12 * Math.PI * 2); x.fillRect(-2, -h/2 + 18, 4, i % 3 ? 10 : 20); x.restore(); }
    const n = sfNow(), m = n.getMinutes(), hr = n.getHours() % 12;
    const hand = (a, len, wd) => { x.save(); x.translate(w/2, h/2); x.rotate(a); x.fillStyle = '#f6efe2'; x.fillRect(-wd/2, -len, wd, len + 12); x.restore(); };
    hand((hr + m / 60) / 12 * Math.PI * 2, 70, 7); hand(m / 60 * Math.PI * 2, 108, 4); x.beginPath(); x.arc(w/2, h/2, 7, 0, 7); x.fill();
  });
  const g = fromGLB('seiko', { case:new THREE.MeshStandardMaterial({ color:'#d4d7dc', roughness:.2, metalness:1 }), dial:new THREE.MeshStandardMaterial({ map:watchTex, roughness:.35 }),
    crystal:glassMat({ thickness:.001 }), strap:M.leather });
  g.position.set(-.42, DESK_Y, -.1); g.rotation.y = -1.9;
  addProp({ id:'seiko', group:g, kind:'personal', caption:() => L().seiko(sfNow().toLocaleTimeString(lang === 'zh' ? 'zh-CN' : 'en-US', { hour:'numeric', minute:'2-digit' })), anchorY:.03 });
}

previewRoom(); await loaded(.76);
// --- the Miata: a 1:32 Soul Red ND RF, modelled in Blender from the real car's dimensions ---
{
  const g = fromGLB('miata', {
    body:new THREE.MeshPhysicalMaterial({ color:'#ffffff', roughness:.3, metalness:.35, clearcoat:1, clearcoatRoughness:.05, envMapIntensity:1.2 }),
    cabin:new THREE.MeshPhysicalMaterial({ color:'#ffffff', roughness:.12, metalness:.2, clearcoat:1, clearcoatRoughness:.04, envMapIntensity:1.4 }),
    tyres:new THREE.MeshStandardMaterial({ color:'#ffffff', roughness:.85 }),
    lamps:new THREE.MeshPhysicalMaterial({ color:'#ffffff', roughness:.08, metalness:.5, clearcoat:1, clearcoatRoughness:.02, envMapIntensity:1.6 }),
    rims:new THREE.MeshStandardMaterial({ color:'#ffffff', roughness:.32, metalness:.9, side:THREE.DoubleSide }) });
  const car = new THREE.Group(); car.add(g); g.scale.setScalar(1 / 26);
  car.position.set(.5, DESK_Y, -.1); car.rotation.y = -2.6;
  addProp({ id:'miata', group:car, kind:'personal', caption:() => L().miata, anchorY:.06 });
}

// --- a paper crane, folded the Hawaii way ---
{
  const paper = canvasTex(256, 256, (x, w, h) => { x.fillStyle = '#b8312b'; x.fillRect(0, 0, w, h); noisy(x, w, h, 12); });
  const g = fromGLB('crane', { paper:new THREE.MeshStandardMaterial({ color:'#c23a31', roughness:.88, side:THREE.DoubleSide, flatShading:true }) });
  g.position.set(.55, DESK_Y - .011, -.33); g.rotation.y = -.1;
  addProp({ id:'crane', group:g, kind:'personal', caption:() => L().crane, anchorY:.07 });
}

// --- a marble bust of the occupant, from a 3D scan made in high school ---
{
  const carrara = new THREE.MeshPhysicalMaterial({ vertexColors:true, color:'#efe9df', roughness:.55, specularIntensity:.55, sheen:.35, sheenColor:'#fff8ee', sheenRoughness:.7,
    envMapIntensity:.22, emissive:'#2c241c' });                // honed, not glossy; the faint warm emissive stands in for light scattering in the stone
  carrara.onBeforeCompile = sh => {                          // grey veins, in the stone's own space so they run through the whole carving
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vStone;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvStone = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vStone;\nfloat stoneGrain;\n' + NOISE).replace('#include <color_fragment>', `
      diffuseColor.rgb *= mix(vec3(1.0), vColor.rgb, .55) * mix(vec3(1.0, .97, .93), vec3(1.0), vColor.g);   // softer, warmer occlusion: light gets into marble
      { vec3 q = vStone * 30.0; float w = snoise(q * .5) * 1.2 + snoise(q * 1.6) * .35;
        float vein = 1.0 - smoothstep(.0, .09, abs(sin(q.x * .7 + q.y * 1.1 + w * 1.8)));
        vein *= smoothstep(.0, .6, snoise(q * .35 + 4.0));                 // veins come and go, as they do in Carrara
        float cloud = snoise(q * .9) * .5 + .5;
        stoneGrain = snoise(vStone * 900.0);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(.8, .82, .86), vein * .55) * (.95 + .05 * cloud); }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + .12 * stoneGrain, .3, .9);');
  };
  const plaque = canvasTex(512, 128, (x, w, h) => { x.fillStyle = '#d9b56a'; x.fillRect(0, 0, w, h); noisy(x, w, h, 8); x.fillStyle = '#2a1c08'; x.textAlign = 'center'; x.font = '700 64px Georgia, serif'; x.fillText('Davy', w / 2, 86); });
  const g = fromGLB('bust', { head:carrara, plinth:M_marble });
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(.05, .0125), new THREE.MeshStandardMaterial({ map:plaque, metalness:.6, roughness:.35, emissive:'#ffffff', emissiveMap:plaque, emissiveIntensity:.12 }));
  plate.position.set(0, .025, .0437); g.add(plate);
  g.position.set(-.66, DESK_Y, -.07); g.rotation.y = .92;   // tucked in the front-left corner, square to the chair: turn left to find me
  const pin = new THREE.SpotLight('#fff3e4', 1.4, .9, .32, .6, 1.6); pin.position.set(.18, .62, .22); pin.target.position.set(0, .12, 0); g.add(pin, pin.target);   // a gallery pin-spot
  addProp({ id:'bust', group:g, kind:'personal', caption:() => L().bust, anchorY:.22 });
}

// --- comms: a desk intercom; every way to reach me is a channel ---
{
  const face = canvasTex(1024, 600, (x, w, h) => {
    const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#d8b46c'); g.addColorStop(.5, '#b48a45'); g.addColorStop(1, '#8f6a30'); x.fillStyle = g; x.fillRect(0, 0, w, h); noisy(x, w, h, 10);
    for (let i = 0; i < 260; i++) { x.strokeStyle = `rgba(255,240,200,${Math.random() * .06})`; x.beginPath(); const y = Math.random() * h; x.moveTo(0, y); x.lineTo(w, y + Math.random() * 4 - 2); x.stroke(); }   // brushed
    x.fillStyle = '#2a1c0a'; for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) { const dx = c - 4, dy = r - 4; if (dx * dx + dy * dy > 18) continue; x.beginPath(); x.arc(160 + dx * 26, 250 + dy * 26, 8, 0, 7); x.fill(); }  // speaker grille
    x.fillStyle = '#120d05'; x.fillRect(330, 120, 600, 160); x.fillStyle = '#ffb347'; x.shadowColor = '#ff9a2a'; x.shadowBlur = 18;
    x.font = '600 92px ui-monospace, "JetBrains Mono", monospace'; x.fillText('contact', 370, 232); x.beginPath(); x.arc(880, 160, 12, 0, 7); x.fill(); x.shadowBlur = 0;
    x.fillStyle = '#3a2a12'; x.font = '600 30px ui-monospace, monospace';
    ['mail', 'github', 'x', 'insta', 'boxd'].forEach((t, i) => { const cx = 380 + i * 115; x.strokeStyle = '#5a4220'; x.lineWidth = 4; x.beginPath(); x.arc(cx, 390, 30, 0, 7); x.stroke(); x.textAlign = 'center'; x.fillText(t, cx, 470); });
    x.textAlign = 'left'; x.font = '500 26px ui-monospace, monospace'; x.fillText('citadel station', 60, 560);
    for (const [a, b] of [[30, 30], [w - 30, 30], [30, h - 30], [w - 30, h - 30]]) { x.fillStyle = '#6a4e22'; x.beginPath(); x.arc(a, b, 11, 0, 7); x.fill(); }
  });
  // a low raised console, its brass face sloped up toward you, with real buttons under the printed labels
  const g = new THREE.Group(), FD = .1, FH = .012, BH = .042, W = .2;
  const prof = new THREE.Shape(); prof.moveTo(-FD / 2, 0); prof.lineTo(FD / 2, 0); prof.lineTo(FD / 2, FH); prof.lineTo(-FD / 2, BH); prof.closePath();
  const bg = new THREE.ExtrudeGeometry(prof, { depth:W, bevelEnabled:true, bevelSize:.003, bevelThickness:.003, bevelSegments:2 }); bg.translate(0, 0, -W / 2);
  const body = new THREE.Mesh(bg, new THREE.MeshStandardMaterial({ color:'#16110d', roughness:.55, metalness:.3 })); body.rotation.y = -Math.PI / 2; body.castShadow = true; g.add(body);
  const slope = Math.atan2(BH - FH, FD), FL = Math.hypot(FD, BH - FH) - .008;
  const front = new THREE.Mesh(new THREE.PlaneGeometry(W - .012, FL), new THREE.MeshStandardMaterial({ map:face, metalness:.45, roughness:.6, emissive:'#ffffff', emissiveMap:face, emissiveIntensity:.14 }));
  front.position.set(0, (FH + BH) / 2 + .0032, 0); front.rotation.x = -Math.PI / 2 + slope; g.add(front);
  const lcd = new THREE.Mesh(new THREE.PlaneGeometry((W - .012) * 600 / 1024, FL * 160 / 600), new THREE.MeshBasicMaterial({ color:'#ffb347', transparent:true, opacity:.22, blending:THREE.AdditiveBlending, depthWrite:false }));
  lcd.position.set((W - .012) * (630 / 1024 - .5), FL * (.5 - 200 / 600), .0006); front.add(lcd);
  const key = new THREE.MeshStandardMaterial({ color:'#2a2016', metalness:.5, roughness:.4 });
  ['mail', 'github', 'x', 'insta', 'boxd'].forEach((t, k) => {
    const b = new THREE.Mesh(new THREE.CylinderGeometry(.0068, .0074, .004, 24), key); b.rotation.x = Math.PI / 2;
    b.position.set((W - .012) * ((380 + k * 115) / 1024 - .5), FL * (.5 - 390 / 600), .002); b.castShadow = true; front.add(b);
  });
  g.position.set(.02, DESK_Y, -.21); g.scale.setScalar(.8);
  addProp({ id:'comms', group:g, kind:'project', tagKey:'tagComms', anchorY:.03 });
}

// --- a recovered payload from the Stanford Student Space Initiative's balloons team ---
{
  const logo = await ASSET.ssi;
  const ink = document.createElement('canvas'); ink.width = ink.height = 384; { const x = ink.getContext('2d'); x.drawImage(logo, 0, 0); x.globalCompositeOperation = 'source-in'; x.fillStyle = '#8c1515'; x.fillRect(0, 0, 384, 384); }
  const sticker = canvasTex(768, 512, (x, w, h) => {
    x.fillStyle = '#f6f3ec'; x.fillRect(0, 0, w, h); noisy(x, w, h, 5);
    x.drawImage(ink, 34, 60, 230, 230);
    x.fillStyle = '#1b1b1b'; x.font = '800 44px Inter, "DejaVu Sans", sans-serif'; x.fillText('STANFORD STUDENT', 290, 120); x.fillText('SPACE INITIATIVE', 290, 172);
    x.font = '600 30px Inter, "DejaVu Sans", sans-serif'; x.fillStyle = '#8c1515'; x.fillText('BALLOONS', 290, 222);
    x.fillStyle = '#1b1b1b'; x.fillRect(34, 318, w - 68, 4);
    x.font = '800 54px Inter, "DejaVu Sans", sans-serif'; x.fillText('IF FOUND, PLEASE CONTACT', 34, 392);
    x.font = '500 34px ui-monospace, monospace'; x.fillText('ssi.stanford.edu · safe science experiment', 34, 452);
  });
  const g = new THREE.Group(), W = .11, H = .075, D = .085;
  const foam = new THREE.MeshStandardMaterial({ color:'#e9e6dc', roughness:.95 });
  const box = new THREE.Mesh(new RoundedBoxGeometry(W, H, D, 3, .006), foam); box.position.y = H / 2; g.add(box);
  const tape = new THREE.MeshStandardMaterial({ color:'#b9bcc2', roughness:.45, metalness:.5 });
  for (const z of [-.036, .036]) { const t = new THREE.Mesh(new THREE.BoxGeometry(W + .002, H + .002, .01), tape); t.position.set(0, H / 2, z); g.add(t); }
  const label = new THREE.Mesh(new THREE.PlaneGeometry(.07, .0467), new THREE.MeshStandardMaterial({ map:sticker, roughness:.6 }));
  label.position.set(W / 2 + .0012, H / 2, 0); label.rotation.y = Math.PI / 2; g.add(label);
  const wire = new THREE.Mesh(new THREE.CylinderGeometry(.0009, .0009, .1, 6), new THREE.MeshStandardMaterial({ color:'#202020', roughness:.5 }));
  wire.position.set(-.03, H + .05, -.02); wire.rotation.z = .12; g.add(wire);
  const loop = new THREE.Mesh(new THREE.TorusGeometry(.012, .0016, 8, 24), new THREE.MeshStandardMaterial({ color:'#e0662a', roughness:.8 }));
  loop.position.set(.02, H + .01, 0); g.add(loop);
  g.position.set(.64, DESK_Y, -.58); g.rotation.y = -1.85;
  addProp({ id:'ssi', group:g, kind:'personal', caption:() => L().ssi, anchorY:.16 });
}

// --- the Stanford seal I sand-cast in brass in ME203, on a little walnut stand ---
{
  const img = await ASSET.seal;
  const N = 1024, relief = surface(N, N, x => x.drawImage(img, 0, 0, N, N), { strength:5 });
  const face = canvasTex(N, N, (x, w, h) => {               // polished high spots, darkened recesses: how a cast plaque ages
    x.fillStyle = '#6a4a1e'; x.fillRect(0, 0, w, h); x.globalCompositeOperation = 'lighter'; x.globalAlpha = 1; x.drawImage(img, 0, 0, w, h);
    x.globalCompositeOperation = 'multiply'; x.fillStyle = '#e2b25e'; x.fillRect(0, 0, w, h); x.globalCompositeOperation = 'source-over'; noisy(x, w, h, 10); });
  const rough = canvasTex(N, N, (x, w, h) => { x.fillStyle = '#b0b0b0'; x.fillRect(0, 0, w, h); x.globalCompositeOperation = 'difference'; x.drawImage(img, 0, 0, w, h); });
  const brass = new THREE.MeshPhysicalMaterial({ map:face, normalMap:relief.normal, normalScale:new THREE.Vector2(.6, .6), roughnessMap:rough, roughness:.85, metalness:.55, specularIntensity:.35, envMapIntensity:1.6, emissive:'#3a2508', emissiveMap:face, emissiveIntensity:.35 });
  const R = .05, g = new THREE.Group(), tilt = new THREE.Group(); g.add(tilt);
  const disc = new THREE.Mesh(new THREE.CircleGeometry(R, 96), brass); disc.position.z = .004; tilt.add(disc);
  const edge = new THREE.Mesh(new THREE.CylinderGeometry(R, R, .008, 96, 1, true), new THREE.MeshStandardMaterial({ color:'#b08a45', metalness:1, roughness:.45 })); edge.rotation.x = Math.PI / 2; tilt.add(edge);
  const back = new THREE.Mesh(new THREE.CircleGeometry(R, 64), new THREE.MeshStandardMaterial({ color:'#6b4f24', metalness:1, roughness:.8 })); back.rotation.y = Math.PI; back.position.z = -.004; tilt.add(back);
  tilt.position.set(0, R + .012, 0); tilt.rotation.x = -.22;
  const stand = new THREE.Mesh(new RoundedBoxGeometry(.07, .014, .035, 2, .003), new THREE.MeshPhysicalMaterial({ color:'#3b1e10', roughness:.35, clearcoat:.6 }));
  stand.position.set(0, .007, -.006); g.add(stand);
  g.position.set(-.18, DESK_Y, -.63); g.rotation.y = .12;
  addProp({ id:'seal', group:g, kind:'personal', caption:() => L().seal, anchorY:.13 });
}

// --- Noguchi's lost 1000 Horsepower Heart, rebuilt from its one archive photograph ---
{
  const plaster = new THREE.MeshPhysicalMaterial({ vertexColors:true, color:'#3d3a37', roughness:.42, sheen:.2, sheenColor:'#8a8178', sheenRoughness:.5, envMapIntensity:.5 });
  const g = fromGLB('heart', { body:plaster });
  const card = canvasTex(320, 200, (x, w, h) => {             // a curator's card propped at its foot
    x.fillStyle = '#ece4d2'; x.fillRect(0, 0, w, h); noisy(x, w, h, 10);
    x.fillStyle = '#a3241c'; x.font = '700 50px Georgia, serif'; x.fillText('MISSING', 22, 66);
    x.fillStyle = '#2a241c'; x.font = 'italic 24px Georgia, serif'; x.fillText('1000 Horsepower Heart', 22, 112);
    x.font = '20px Georgia, serif'; x.fillText('Isamu Noguchi · c. 1938', 22, 144); x.fillText('plaster, paint · whereabouts unknown', 22, 172); });
  // held off the left wall on a brass arm from a round wall plate; the card is a plaque on the wall right under it
  const SY = 1.0, SD = .2, SZ = -.5;   // far enough back to be in the first view
  const mount = new THREE.Group(); mount.position.set(-HW, SY, SZ); scene.add(mount);
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(.04, .044, .01, 40), M.brass); plate.rotation.z = Math.PI / 2; plate.position.set(.005, .13, 0); mount.add(plate);
  const arm = new THREE.Mesh(new THREE.CylinderGeometry(.009, .011, SD * .5, 20), M.brass); arm.rotation.z = Math.PI / 2; arm.position.set(SD * .25, .13, 0); arm.castShadow = true; mount.add(arm);
  const collar = new THREE.Mesh(new THREE.TorusGeometry(.014, .004, 10, 28), M.brass); collar.rotation.y = Math.PI / 2; collar.position.set(SD * .44, .13, 0); mount.add(collar);
  const frame = new THREE.Mesh(new THREE.BoxGeometry(.004, .056, .088), M.brass); frame.position.set(.002, -.09, 0); mount.add(frame);
  const c = new THREE.Mesh(new THREE.PlaneGeometry(.08, .05), new THREE.MeshStandardMaterial({ map:card, color:'#b7b1a6', roughness:.9 }));
  c.position.set(.0045, -.09, 0); c.rotation.y = Math.PI / 2; mount.add(c);
  g.position.set(-HW + SD * .5, SY, SZ); g.rotation.y = .75; g.scale.setScalar(1.9);
  const pin = new THREE.SpotLight('#fff1dc', 4, 1.4, .35, .6, 1.4); pin.position.set(-HW + .35, SY + .55, SZ + .25); pin.target.position.set(-HW + SD * .5, SY + .15, SZ); scene.add(pin, pin.target);   // lit like the museum piece it was
  addProp({ id:'heart', group:g, kind:'personal', caption:() => L().heart, anchorY:.28, noLift:true });
  mount.traverse(m => m.userData.prop = props.at(-1));
}

await loaded(.84);
// --- Curiosity in miniature (NASA/JPL-Caltech model), for the JPL Mars VR work ---
{
  const rover = await ASSET.rover;
  rover.scale.setScalar(.036); rover.traverse(m => { if (m.isMesh) { m.castShadow = true; if (m.material) m.material.envMapIntensity = .6; } });
  const g = new THREE.Group(); g.add(rover);
  g.position.set(-.5, DESK_Y, -.31); g.rotation.y = .6;
  addProp({ id:'rover', group:g, kind:'personal', caption:() => L().rover, anchorY:.1 });
}

// --- a Raspberry Pi, the brains of a college smart home ---
{
  const W = .085, D = .056, g = new THREE.Group();
  const pcb = canvasTex(512, 338, (x, w, h) => {
    x.fillStyle = '#1d6b3a'; x.fillRect(0, 0, w, h); noisy(x, w, h, 8);
    x.strokeStyle = 'rgba(214,180,90,.55)'; x.lineWidth = 2;
    for (let i = 0; i < 40; i++) { let X = Math.random() * w, Y = Math.random() * h; x.beginPath(); x.moveTo(X, Y); X += (Math.random() - .5) * 160; x.lineTo(X, Y); Y += (Math.random() - .5) * 120; x.lineTo(X, Y); x.stroke(); }
    x.fillStyle = '#d8b35a'; for (const [X, Y] of [[20, 20], [w - 20, 20], [20, h - 20], [w - 140, h - 20]]) { x.beginPath(); x.arc(X, Y, 11, 0, 7); x.fill(); x.fillStyle = '#111'; x.beginPath(); x.arc(X, Y, 6, 0, 7); x.fill(); x.fillStyle = '#d8b35a'; }
    x.fillStyle = 'rgba(255,255,255,.85)'; x.font = '600 18px sans-serif'; x.fillText('Raspberry Pi 3 Model B', 120, h - 60); x.font = '13px sans-serif'; x.fillText('© Raspberry Pi 2016', 120, h - 40); });
  const board = new THREE.Mesh(new THREE.BoxGeometry(W, .0016, D), [M.ti, M.ti, new THREE.MeshStandardMaterial({ map:pcb, roughness:.55 }), M.ti, M.ti, M.ti]);
  board.position.y = .0035; g.add(board);
  const chip = (w, h, d, x, z, mat) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, .0043 + h / 2, z); m.castShadow = true; g.add(m); return m; };
  const tin = new THREE.MeshStandardMaterial({ color:'#b8bcc2', metalness:.6, roughness:.4 }), black = new THREE.MeshStandardMaterial({ color:'#151515', roughness:.5 });
  chip(.014, .0012, .014, -.012, .002, new THREE.MeshStandardMaterial({ color:'#8e9296', metalness:.8, roughness:.35 }));   // SoC
  chip(.021, .0135, .016, W / 2 - .009, -.018, tin); chip(.017, .016, .013, W / 2 - .007, .002, tin); chip(.017, .016, .013, W / 2 - .007, .02, tin);   // ethernet, USB
  chip(.051, .0085, .005, -.007, -D / 2 + .0035, black);                                   // GPIO header
  for (let i = 0; i < 20; i++) for (const r of [0, 1]) chip(.0007, .006, .0007, -.007 - .024 + i * .00254, -D / 2 + .0023 + r * .00254, new THREE.MeshStandardMaterial({ color:'#d4af37', metalness:1, roughness:.3 })).position.y = .0085 + .003;
  chip(.015, .006, .011, -.015, D / 2 - .004, tin);                                       // HDMI
  for (const [x, z] of [[-W / 2 + .004, -D / 2 + .004], [W / 2 - .025, -D / 2 + .004], [-W / 2 + .004, D / 2 - .004], [W / 2 - .025, D / 2 - .004]]) {
    const f = new THREE.Mesh(new THREE.CylinderGeometry(.0028, .0028, .0034, 12), new THREE.MeshStandardMaterial({ color:'#d9d2c4', roughness:.7 })); f.position.set(x, .0017, z); g.add(f); }   // nylon standoffs
  g.position.set(.41, DESK_Y, -.23); g.rotation.y = -.3;
  addProp({ id:'pi', group:g, kind:'personal', caption:() => L().pi, anchorY:.03 });
}

// --- Google Glass, Explorer Edition, resting on its temples ---
{
  const g = new THREE.Group(), ti = new THREE.MeshStandardMaterial({ color:'#a7acb2', metalness:1, roughness:.28 }), shell = new THREE.MeshPhysicalMaterial({ color:'#2a2c30', roughness:.35, clearcoat:.5 });
  const band = new THREE.CatmullRomCurve3([[-.064, .006, -.13], [-.066, .009, -.06], [-.064, .014, -.004], [-.03, .016, .006], [0, .015, .008], [.03, .016, .006], [.064, .014, -.004]].map(p => new THREE.Vector3(...p)));
  g.add(new THREE.Mesh(new THREE.TubeGeometry(band, 64, .0016, 8), ti));
  for (const sx of [-1, 1]) { const pad = new THREE.Mesh(new THREE.SphereGeometry(.004, 12, 8), new THREE.MeshStandardMaterial({ color:'#cfd3d6', transparent:true, opacity:.55, roughness:.4 })); pad.scale.set(.6, 1.2, .5); pad.position.set(sx * .008, .009, .004); g.add(pad); }
  const arm = new THREE.Mesh(new RoundedBoxGeometry(.009, .016, .07, 3, .004), shell); arm.position.set(.068, .015, -.04); g.add(arm);
  const pod = new THREE.Mesh(new RoundedBoxGeometry(.011, .015, .032, 3, .005), shell); pod.position.set(.068, .011, -.11); g.add(pod);
  const tether = new THREE.Mesh(new THREE.BoxGeometry(.004, .004, .03), shell); tether.position.set(.068, .009, -.08); g.add(tether);
  const prism = new THREE.Mesh(new THREE.BoxGeometry(.01, .01, .016), glassMat({ thickness:.01 })); prism.position.set(.054, .021, .01); g.add(prism);
  const lensMount = new THREE.Mesh(new THREE.BoxGeometry(.006, .008, .006), shell); lensMount.position.set(.064, .019, .004); g.add(lensMount);
  g.traverse(m => { if (m.isMesh) m.castShadow = true; });
  g.position.set(-.14, DESK_Y, -.47); g.rotation.y = .25;
  addProp({ id:'googleglass', group:g, kind:'personal', caption:() => L().glassG, anchorY:.04 });
}

// --- a Bloomberg Terminal keyboard under the hologram: the old terminal under the new screen ---
{
  const U = .0165, GAP = .0016;                                 // key pitch, a little under the real 19mm
  const C = { k:'#1d1e20', y:'#e9a91a', r:'#c8231e', g:'#36a046', t:'#2fa3b8', w:'#e6e3da' };
  // the Starboard layout: a green row and the red/yellow market row above the usual board, nav block, numpad
  const keys = [], put = (x, y, list) => { for (const [t, w = 1, c = 'k', h = 1] of list) { if (t !== null) keys.push({ t, x, y, w, h, c }); x += w; } };
  const F = [2, 6.5, 11];                                       // where the three F-key groups start
  put(F[0], 0, [['NEWS', 1, 'g'], ['CONN DFLT', 1, 'w']]); put(F[1], 0, [['MENU', 2, 'g'], ['MSG', 1, 'g'], ['IB', 1, 'g']]); put(F[2], 0, [['PANEL', 2, 'g'], ['GRAB', 1, 'g'], ['MON', 1, 'g']]);
  put(15.25, 0, [['', 1, 't'], ['', 1, 't'], ['', 1, 't']]); put(18.5, 1, [['◀◀'], ['▶'], ['▶▶'], ['♪']]);
  put(0, 1, [['CANCEL', 1, 'r']]); put(F[0], 1, [['HELP', 1, 'g'], ['GOVT', 1, 'y'], ['CORP', 1, 'y'], ['MTGE', 1, 'y']]);
  put(F[1], 1, [['M-MKT', 1, 'y'], ['MUNI', 1, 'y'], ['PFD', 1, 'y'], ['EQUITY', 1, 'y']]); put(F[2], 1, [['CMDTY', 1, 'y'], ['INDEX', 1, 'y'], ['CRNCY', 1, 'y'], ['CLIENT', 1, 'y']]);
  put(15.25, 1, [['PRINT', 1, 'g'], ['SCRL'], ['BRK', 1, 'r']]);
  const R = 2.3;                                                // the main board starts here
  put(0, R, [['~'], ...'1234567890-='.split('').map(c => [c]), ['BKSP', 2]]);
  put(0, R + 1, [['TAB', 1.5], ...'QWERTYUIOP[]'.split('').map(c => [c]), ['\\', 1.5]]);
  put(0, R + 2, [['CAPS', 1.75], ...'ASDFGHJKL;\''.split('').map(c => [c]), ['<GO>', 2.25, 'g']]);
  put(0, R + 3, [['SHIFT', 2.25], ...'ZXCVBNM,./'.split('').map(c => [c]), ['SHIFT', 2.75]]);
  put(0, R + 4, [['CTRL', 1.25], ['⊞', 1.25], ['ALT', 1.25, 'g'], [' ', 6.25], ['ALT', 1.25, 'g'], ['', 1.25, 't'], ['▤', 1.25], ['CTRL', 1.25]]);
  put(15.25, R, [['INS'], ['HOME'], ['PG UP']]); put(15.25, R + 1, [['DEL'], ['END', 1, 'g'], ['PG DN']]);
  put(16.25, R + 3, [['↑']]); put(15.25, R + 4, [['←'], ['↓'], ['→']]);
  put(18.5, R, [['NUM'], ['/'], ['*'], ['−']]); put(18.5, R + 1, [['7'], ['8'], ['9']]); put(21.5, R + 1, [['+', 1, 'k', 2]]);
  put(18.5, R + 2, [['4'], ['5'], ['6']]); put(18.5, R + 3, [['1'], ['2'], ['3']]); put(21.5, R + 3, [['ENT', 1, 'g', 2]]); put(18.5, R + 4, [['0', 2], ['.']]);
  const Wk = 22.5, Dk = R + 5;
  const PX = 64, cw = Math.ceil(Wk * PX), ch = Math.ceil(Dk * PX);
  const tex = canvasTex(cw, ch, (x) => {
    x.fillStyle = C.k; x.fillRect(0, 0, cw, ch);
    for (const k of keys) {
      const X = k.x * PX, Y = k.y * PX, w = k.w * PX, h = k.h * PX;
      x.fillStyle = C[k.c]; x.fillRect(X, Y, w, h);
      const lg = x.createLinearGradient(0, Y, 0, Y + h); lg.addColorStop(0, 'rgba(255,255,255,.1)'); lg.addColorStop(1, 'rgba(0,0,0,.18)'); x.fillStyle = lg; x.fillRect(X, Y, w, h);
      x.fillStyle = k.c === 'k' || k.c === 'r' ? '#f2f0ea' : '#14130f';
      const one = k.t.length === 1; x.font = `700 ${one ? 20 : k.t.length > 5 ? 11 : 13}px Helvetica, Arial, sans-serif`;
      x.textAlign = one ? 'left' : 'left'; x.textBaseline = 'top';
      if (k.t.includes(' ') && k.t.length > 6) { const [l1, ...l2] = k.t.split(' '); x.fillText(l1, X + 7, Y + 8); x.fillText(l2.join(' '), X + 7, Y + 24); }
      else x.fillText(k.t, X + 7, Y + 8);
    }
  });
  const geos = keys.map(k => {
    const w = k.w * U - GAP, d = k.h * U - GAP, geo = new THREE.BoxGeometry(w, .007, d);
    const uv = geo.attributes.uv, u0 = k.x / Wk, u1 = (k.x + k.w) / Wk, v0 = 1 - (k.y + k.h) / Dk, v1 = 1 - k.y / Dk, eu = .06 / Wk, ev = .06 / Dk;
    for (let i = 0; i < uv.count; i++) {
      if (i >= 8 && i < 12) uv.setXY(i, uv.getX(i) ? u1 - eu : u0 + eu, uv.getY(i) ? v1 - ev : v0 + ev);   // +y face: the legend
      else uv.setXY(i, u1 - eu, v0 + ev);                                                                     // sides: the key's own colour
    }
    geo.translate((k.x + k.w / 2) * U - Wk * U / 2, .0185, (k.y + k.h / 2) * U - Dk * U / 2);
    return geo;
  });
  const g = new THREE.Group();
  const caps = new THREE.Mesh(mergeGeometries(geos), new THREE.MeshPhysicalMaterial({ map:tex, roughness:.55, clearcoat:.2, clearcoatRoughness:.6 }));
  caps.rotation.x = .06; caps.castShadow = true; g.add(caps);
  const base = new THREE.Mesh(new RoundedBoxGeometry(Wk * U + .014, .016, Dk * U + .02, 3, .004), new THREE.MeshStandardMaterial({ color:'#121314', roughness:.75 }));
  base.position.y = .008; base.rotation.x = .06; base.castShadow = true; g.add(base);
  const badge = canvasTex(256, 40, (x, w, h) => { x.fillStyle = '#121314'; x.fillRect(0, 0, w, h); x.fillStyle = '#d9d6cf'; x.font = '700 26px Helvetica, Arial, sans-serif'; x.textBaseline = 'middle'; x.fillText('Bloomberg', 6, h / 2 + 1); });
  const lb = new THREE.Mesh(new THREE.PlaneGeometry(.05, .0078), new THREE.MeshStandardMaterial({ map:badge, roughness:.5 }));
  lb.position.set(Wk * U / 2 - .035, .0207, -Dk * U / 2 + .006); lb.rotation.x = -Math.PI / 2 + .06; g.add(lb);
  g.position.set(.24, DESK_Y, -.41); g.rotation.y = Math.atan2(-.24, .94); g.scale.setScalar(.8);
  addProp({ id:'bloomberg', group:g, kind:'personal', caption:() => L().bbg, anchorY:.03 });
}

// --- a Leap Motion, standing in for a trackpad: hand tracking was my thing back in the day ---
{
  const g = new THREE.Group();
  const body = new THREE.Mesh(new RoundedBoxGeometry(.08, .011, .03, 3, .004), new THREE.MeshStandardMaterial({ color:'#c4c8cc', metalness:1, roughness:.32 }));
  body.position.y = .0055; body.castShadow = true; g.add(body);
  const top = new THREE.Mesh(new THREE.PlaneGeometry(.074, .024), new THREE.MeshPhysicalMaterial({ color:'#060708', roughness:.04, clearcoat:1, envMapIntensity:1.4 }));
  top.rotation.x = -Math.PI / 2; top.position.y = .0111; g.add(top);
  for (const sx of [-1, 1]) { const ir = new THREE.Mesh(new THREE.CircleGeometry(.0028, 16), new THREE.MeshBasicMaterial({ color:'#3a0d10' })); ir.rotation.x = -Math.PI / 2; ir.position.set(sx * .02, .0112, 0); g.add(ir); }
  const led = new THREE.Mesh(new THREE.BoxGeometry(.003, .0015, .0008), new THREE.MeshBasicMaterial({ color:new THREE.Color('#38ff7a').multiplyScalar(2) })); led.position.set(0, .006, .0151); g.add(led);
  g.position.set(.02, DESK_Y, -.11);
  addProp({ id:'leap', group:g, kind:'personal', caption:() => L().leap, anchorY:.02 });
}

// --- the resume ---
{
  const tex = await ASSET.resume; tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const g = new THREE.Group();
  const paper = new THREE.Mesh(new THREE.BoxGeometry(.21, .0008, .297), [M.paper, M.paper, new THREE.MeshStandardMaterial({ map:tex, roughness:.95 }), M.paper, M.paper, M.paper]);
  paper.position.y = .0005; g.add(paper);
  g.position.set(-.2, DESK_Y, -.12); g.rotation.y = .16;
  addProp({ id:'resume', group:g, kind:'resume', tagKey:'tagResume', anchorY:.02, tagX:.05, tagZ:.1, noLift:true });
}

previewRoom(); await loaded(.9);
// --- Mui, loafing on the resume like in his birthday-candle photo: head up, eyes shut, paws tucked, tail along his side ---
// modelled and textured in Blender (blender/build.py)
// the orb's cyan glow would wash him out as he hops past it, so his materials skip that one light
const orbView = { value:new THREE.Vector3() };
scene.onBeforeRender = (r, s, cam) => orbView.value.setFromMatrixPosition(orb.userData.light.matrixWorld).applyMatrix4(cam.matrixWorldInverse);
const noOrb = m => { m.onBeforeCompile = sh => { sh.uniforms.orbView = orbView;
  sh.fragmentShader = 'uniform vec3 orbView;\n' + sh.fragmentShader.replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace('getPointLightInfo( pointLight, geometryPosition, directLight );',
    'getPointLightInfo( pointLight, geometryPosition, directLight ); if ( distance( pointLight.position, orbView ) < .003 ) directLight.color = vec3( 0. );')); }; return m; };
const cat = await (async () => {
  const g = new THREE.Group();
  // the coat is painted and baked in Blender: his dusty apricot-cream tabby times combed fur strands, plus the strands' relief as a normal map
  const [furMap, furNrm] = await Promise.all([ASSET.fur, ASSET.furNormal]);
  furMap.colorSpace = THREE.SRGBColorSpace; [furMap, furNrm].forEach(t => { t.flipY = false; t.anisotropy = 8; });
  const furVC = noOrb(new THREE.MeshPhysicalMaterial({ map:furMap, normalMap:furNrm, normalScale:new THREE.Vector2(1, 1), roughness:.82,
    sheen:1, sheenColor:new THREE.Color('#f4ece6'), sheenRoughness:.38, envMapIntensity:.45, specularIntensity:.2, emissive:'#ffffff', emissiveMap:furMap, emissiveIntensity:.03 }));
  const part = n => new THREE.Mesh(glb(n).geometry, furVC);

  // a loaf has no legs: four tucked under the torso unfold when he stands
  const torso = new THREE.Group(); g.add(torso);
  const body = part('cat_body'); torso.add(body);
  const tailGroup = new THREE.Group(); torso.add(tailGroup); tailGroup.add(part('cat_tail'));
  const headPivot = new THREE.Group(); headPivot.position.copy(glb('cat_headpivot').position); torso.add(headPivot);
  const pawMat = noOrb(new THREE.MeshPhysicalMaterial({ color:'#efe3d8', roughness:.9, sheen:1, sheenColor:new THREE.Color('#fff2e0'), sheenRoughness:.4 }));
  // legs wear his own coat: a patch of the flank's fur, mapped onto a tapered leg (thick at the haunch, thin at the ankle)
  const flank = (() => { const P = body.geometry.attributes.position, U = body.geometry.attributes.uv; let best = 0;
    for (let i = 1; i < P.count; i++) if (Math.abs(P.getX(i)) - Math.abs(P.getY(i) - .04) > Math.abs(P.getX(best)) - Math.abs(P.getY(best) - .04)) best = i;
    return [U.getX(best), U.getY(best)]; })();
  const legGeo = k => { const g2 = new THREE.LatheGeometry([[0, 0], [.0095, 0], [.0105, .2], [.0125, .55], [.017, .85], [.02, 1], [0, 1.05]].map(([r, y]) => new THREE.Vector2(r * k, y)), 14), uv = g2.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, flank[0] + (uv.getX(i) - .5) * .05, flank[1] + (uv.getY(i) - .5) * .09);
    return g2; };
  const legGeos = [legGeo(.85), legGeo(1.1)];
  const legs = [[.04, .082, 1], [-.04, .082, 1], [.047, -.075, 0], [-.047, -.075, 0]].map(([x, z, front]) => {
    const leg = new THREE.Group(); leg.position.set(x, .004, z); leg.visible = false; g.add(leg);
    const shin = new THREE.Mesh(legGeos[front ? 0 : 1], furVC); leg.add(shin);
    const paw = new THREE.Mesh(new THREE.SphereGeometry(.012, 12, 8), pawMat); paw.scale.set(1, .55, 1.3); paw.position.set(0, .004, .004); leg.add(paw);
    leg.userData = { shin, paw }; return leg;
  });
  headPivot.add(part('cat_head'));
  const ears = ['cat_ear_l', 'cat_ear_r'].map(n => {
    const node = glb(n), seat = new THREE.Group(); seat.position.copy(node.position); seat.quaternion.copy(node.quaternion); seat.scale.copy(node.scale); headPivot.add(seat);
    const ear = new THREE.Group(); ear.userData.rx0 = 0; seat.add(ear); ear.add(part(n)); return ear;
  });
  // his collar: red strap, grey reflective stripe, black tracker holder. ?collar=0 leaves it off
  const collar = glb('cat_collar') && new THREE.Mesh(glb('cat_collar').geometry, noOrb(new THREE.MeshStandardMaterial({ vertexColors:true, roughness:.72, envMapIntensity:.5 })));
  if (collar) { collar.visible = Q.get('collar') !== '0'; body.add(collar); }
  // open eyes, shown only while he's up and about; at rest they are shut, a soft line painted in the fur.
  // Each is a small patch of his face (cat_look_*) painted here: pale gold iris, soft pupil, thin pink-brown lids, fading into the fur around it.
  const lookCv = document.createElement('canvas'); lookCv.width = 192; lookCv.height = 128;
  const lookTex = new THREE.CanvasTexture(lookCv); lookTex.colorSpace = THREE.SRGBColorSpace; lookTex.flipY = false; lookTex.anisotropy = 4;
  const lookMat = noOrb(new THREE.MeshStandardMaterial({ map:lookTex, transparent:true, depthWrite:false, roughness:.45, emissive:'#ffffff', emissiveMap:lookTex, emissiveIntensity:.06, polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-2 }));
  const eyes = ['cat_look_l', 'cat_look_r'].map(n => { const m = new THREE.Mesh(glb(n).geometry, lookMat); m.visible = false; m.renderOrder = 2; headPivot.add(m); return m; });
  let lookOpen = -1;
  const look = open => {                                              // 0 shut .. 1 open; lids part from the painted shut line, lower lid staying a little raised (a happy squint)
    if (Math.abs(open - lookOpen) < .01) return; lookOpen = open; eyes.forEach(m => m.visible = open > .02); if (open <= .02) return;
    const x = lookCv.getContext('2d'), W = 192, H = 128, o = open; x.clearRect(0, 0, W, H);
    const s = t => Math.sin(Math.PI * t) ** .75, shut = t => 74 - 11 * (2 * t - 1) ** 2, up = t => shut(t) - 46 * o * s(t), lo = t => shut(t) + 13 * o * s(t);
    const X = t => 12 + 168 * t, edge = f => { for (let i = 0; i <= 40; i++) x.lineTo(X(f === up ? i / 40 : 1 - i / 40), f(f === up ? i / 40 : 1 - i / 40)); };
    x.save(); x.beginPath(); x.moveTo(X(0), up(0)); edge(up); edge(lo); x.closePath(); x.clip();
    const g0 = x.createRadialGradient(96, 58, 4, 96, 58, 86); [[0, '#c0a068'], [.3, '#cbb07c'], [.6, '#d7c89f'], [1, '#d6d0aa']].forEach(([a, c]) => g0.addColorStop(a, c)); x.fillStyle = g0; x.fillRect(0, 0, W, H);
    x.filter = 'blur(2.5px)'; x.fillStyle = '#1a120c'; x.beginPath(); x.ellipse(96, 58, 18, 27, 0, 0, Math.PI * 2); x.fill(); x.filter = 'none';   // a soft oval pupil
    const sh = x.createLinearGradient(0, up(.5), 0, up(.5) + 26); sh.addColorStop(0, 'rgba(84,58,40,.55)'); sh.addColorStop(1, 'rgba(84,58,40,0)'); x.fillStyle = sh; x.fillRect(0, 0, W, H);   // shade under the upper lid
    x.filter = 'blur(2px)'; x.fillStyle = 'rgba(255,255,255,.75)'; x.beginPath(); x.ellipse(78, Math.max(50, up(.4) + 14), 7, 5.5, 0, 0, Math.PI * 2); x.fill(); x.filter = 'none';   // a gentle wet highlight
    x.restore();
    x.lineCap = 'round'; x.filter = 'blur(1px)';
    x.strokeStyle = '#8f5e55'; x.lineWidth = 3.2; x.beginPath(); x.moveTo(X(0), up(0)); edge(up); x.stroke();
    x.strokeStyle = '#b08a80'; x.lineWidth = 2.2; x.beginPath(); x.moveTo(X(1), lo(1)); edge(lo); x.stroke(); x.filter = 'none';
    lookMat.opacity = Math.min(1, open * 3); lookTex.needsUpdate = true;
  };
  // whiskers: pure white and long, drooping in a soft fan
  const nose = glb('cat_nose').position, wh = [];
  const hair = (a, b, lift) => { const m = a.clone().lerp(b, .5).add(lift); let p = a;
    for (let i = 1; i <= 8; i++) { const s = i / 8, q = a.clone().multiplyScalar((1 - s) ** 2).addScaledVector(m, 2 * s * (1 - s)).addScaledVector(b, s * s); wh.push(p, q); p = q; } };
  for (const s of [-1, 1]) for (let r = 0; r < 3; r++) for (let k = 0; k < 2; k++) {
    const h = Math.abs(Math.sin(r * 12.9898 + k * 78.233 + s) * 43758.5453) % 1, L = .034 + .016 * k + .006 * h, e = .08 - r * .2 + (h - .5) * .1;
    const a = new THREE.Vector3(nose.x + s * (.0062 + k * .002), nose.y - .0045 - r * .0018, nose.z - .0068 - k * .002);
    hair(a, a.clone().add(new THREE.Vector3(s * Math.cos(e), Math.sin(e) - .15, -.2 - .1 * h).multiplyScalar(L)), new THREE.Vector3(0, .1 * L, .08 * L));
  }
  const whiskers = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(wh), new THREE.LineBasicMaterial({ color:'#ffffff', transparent:true, opacity:.32 }));
  headPivot.add(whiskers);
  const lids = [];
  // asleep: chin dipped. awake: head lifts and turns to you.
  const qSleep = new THREE.Quaternion().setFromEuler(new THREE.Euler(.32, .08, .05)), qAwake = new THREE.Quaternion().setFromEuler(new THREE.Euler(-.06, -.55, 0));
  headPivot.quaternion.copy(qSleep);
  const shells = [], bodyShells = [];

  g.position.set(-.2, DESK_Y + .0012, -.13); g.rotation.y = .75;
  // a soft reading light over the resume, so his face and his real colour read: he is pale and dusty, and the room's lamps are amber
  const pin = new THREE.SpotLight('#ffedda', .72, 1.2, .3, .8, 1.5); pin.position.set(0, DESK_Y + .55, .3); pin.target.position.set(-.19, DESK_Y + .05, -.1); scene.add(pin, pin.target);
  shadowAll(g); g.traverse(m => { if (m.userData.fur) m.castShadow = false; });
  const p = addProp({ id:'cat', group:g, kind:'cat', tagKey:'tagCat', anchorY:.13, noLift:true });
  Object.assign(p, { home:{ pos:g.position.clone(), rot:g.rotation.y }, parts:{ torso, legs, body, bodyShells, headPivot, qSleep, qAwake, lids, eyes, look, ears, whiskers, tailGroup, collar }, shells, awake:false, wake:0, pet:0, petDir:new THREE.Vector3(), twitch:0 });
  return p;
})();

// purring, synthesised: lowpassed noise, pulsed ~25 times a second, swelling with each breath
let actx = null, purrGain = null, soundOn = localStorage.getItem('sound') !== 'off';
function purr(on) {
  if (!actx) {
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; actx = new AC();
    const len = actx.sampleRate * 2, buf = actx.createBuffer(1, len, actx.sampleRate), d = buf.getChannelData(0); for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = actx.createBufferSource(); src.buffer = buf; src.loop = true;
    const lp = actx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 320; lp.Q.value = 2;
    const am = actx.createGain(); am.gain.value = .55;
    const pulse = actx.createOscillator(); pulse.frequency.value = 25; const pg = actx.createGain(); pg.gain.value = .45; pulse.connect(pg).connect(am.gain);
    const breath = actx.createOscillator(); breath.frequency.value = .42; const bg = actx.createGain(); bg.gain.value = .25; breath.connect(bg).connect(am.gain);
    purrGain = actx.createGain(); purrGain.gain.value = 0;
    src.connect(lp).connect(am).connect(purrGain).connect(actx.destination); src.start(); pulse.start(); breath.start();
  }
  if (actx.state === 'suspended') actx.resume();
  const t = actx.currentTime; purrGain.gain.cancelScheduledValues(t); purrGain.gain.setTargetAtTime(soundOn ? (on ? .9 : .14) : 0, t, on ? .12 : .6);
}

const soundEl = document.getElementById('sound');
const SPEAKER = '<path d="M3 9h4l5-4v14l-5-4H3z"/>';
const soundLabel = () => {
  soundEl.innerHTML = `<svg viewBox="2 3 20 18" aria-hidden="true">${SPEAKER}${soundOn
    ? '<path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'
    : '<path d="M16 9.5l5 5M21 9.5l-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>'}</svg>`;
  soundEl.setAttribute('aria-label', L().sound); soundEl.title = L().sound;
};
soundEl.onclick = e => { e.preventDefault(); soundOn = !soundOn; localStorage.setItem('sound', soundOn ? 'on' : 'off'); soundLabel(); purr(cat.purring); };
const firstTouch = () => { purr(cat.purring); removeEventListener('pointerdown', firstTouch); removeEventListener('keydown', firstTouch); };
addEventListener('pointerdown', firstTouch); addEventListener('keydown', firstTouch);
soundLabel(); addEventListener('langchange', soundLabel);


props.forEach(p => { if (!['windborne', 'glitch', 'projector', 'cat', 'shodan'].includes(p.id)) shadowAll(p.group); });

await loaded(.95);
// ================= camera: you're in the chair =================
let focused = false, fly = null, portrait = false;
const EYE = new THREE.Vector3(), AIM = new THREE.Vector3();
const camState = { pos:new THREE.Vector3(), look:new THREE.Vector3() };
const look = { yaw:0, pitch:0, ty:0, tp:0, drag:0, dy:0, dp:0 };   // ty/tp: targets; drag offsets accumulate on touch
let LIM = { yaw:.45, up:.38, down:.22 };

function placeProjector() {
  const pp = props.find(p => p.id === 'projector');
  HOLO.lift = .04; HOLO.w = portrait ? .32 : .38; HOLO.h = portrait ? .2 : .22; projector.position.set(.26, DESK_Y, -.58); projector.rotation.y = Math.atan2(EYE.x - .26, EYE.z + .58);   // above the keyboard, phone or desktop
  pp.base.copy(projector.position); pp.anchorY = HOLO.lift + HOLO.h + .03;
  if (!holoState.to) sizeHolo(HOLO.w, HOLO.h);
}
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false); composer.setPixelRatio(dpr); composer.setSize(w, h);
  camera.aspect = w / h;
  portrait = w < h * .95;
  const v = portrait ? VIEW.phone : VIEW.desk; camera.fov = v.fov(camera.aspect); EYE.set(...v.eye); AIM.set(...v.aim);
  LIM = portrait ? { yaw:.72, up:.42, down:.3 } : { yaw:.3, up:.26, down:.18 };
  placeProjector();
  if (!focused && !fly) { camState.pos.copy(EYE); camState.look.copy(AIM); }
  if (focused && !fly) placeFocus(true);
  camera.updateProjectionMatrix();
  document.getElementById('hint').textContent = portrait ? L().hintPhone : L().hintDesk;
}
addEventListener('resize', resize); resize();

// ================= tags, captions, the log =================
const tagLayer = document.getElementById('tags');
const tagText = p => { const pr = !p.tagKey && byId(p.id); return pr ? pname(pr) : p.tagKey ? L()[p.tagKey] : p.tag.split(' · ')[0]; };
function typeTag(p) {                                             // the label types itself in, a letter at a time
  const el = p.el, full = tagText(p); clearInterval(el.typer); let i = 0; el.textContent = ''; el.classList.add('typing');
  el.typer = setInterval(() => { el.textContent = full.slice(0, ++i); if (i >= full.length) { clearInterval(el.typer); setTimeout(() => el.classList.remove('typing'), 600); } }, 34);
}
let hover = null;
props.forEach(p => {
  if (!p.tag && !p.tagKey) return;
  const a = document.createElement('a'); a.className = 'tag'; a.textContent = tagText(p);
  a.addEventListener('click', e => { e.preventDefault(); activate(p); });
  a.addEventListener('mouseenter', () => hover = p); a.addEventListener('mouseleave', () => hover = null);
  tagLayer.appendChild(a); p.el = a;
});
const glows = props.filter(p => !['glitch', 'projector', 'windborne', 'shodan'].includes(p.id));
const captionEl = document.getElementById('caption'); let captionTimer, captionTyper, captionText = '';
function say(text, ms = 4200) {                                 // a subtitle that types itself out, the way found things speak in games
  clearTimeout(captionTimer); if (ms) captionTimer = setTimeout(() => captionEl.classList.remove('on'), ms + text.length * 22);
  if (text === captionText && captionEl.classList.contains('on')) return;
  // the whole line is laid out from the start, the untyped part invisible, so words never move as it types and wraps
  captionText = text; clearInterval(captionTyper); let i = 0;
  const typed = document.createTextNode(''), caret = document.createElement('span'), rest = document.createElement('span');
  caret.className = 'caret'; rest.className = 'rest'; rest.textContent = text; captionEl.replaceChildren(typed, caret, rest); captionEl.classList.add('on', 'typing');
  captionTyper = setInterval(() => { i += 2; typed.data = text.slice(0, i); rest.textContent = text.slice(i); if (i >= text.length) { clearInterval(captionTyper); captionEl.classList.remove('typing'); } }, 22);
}
const unsay = (ms = 900) => { clearTimeout(captionTimer); captionTimer = setTimeout(() => { captionEl.classList.remove('on'); captionText = ''; }, ms); };
const hoverLine = p => {                                         // what a prop says when you look at it
  const cap = typeof p.caption === 'function' ? p.caption() : p.caption;
  if (cap) return cap;
  if (p.id === 'cat') return L().catHover;
  const pr = byId(p.id) || (p.kind === 'projector' && holoState.id && byId(holoState.id));
  if (pr) return pr[lang].tag || pname(pr);   // the floating label already names it
  if (p.kind === 'projector') return L().tagProjects;
  return null;
};
let lastHover = null;
const opens = p => p.kind !== 'personal' && p.kind !== 'cat';   // these open a page: cool cyan; keepsakes that only speak glow warm
const hintEl = document.getElementById('hint'); const hideHint = () => hintEl.style.opacity = 0; setTimeout(hideHint, 9000);

function activate(p) {
  select('object', p.id); hideHint();
  if (p.id === 'cat') return petTap();
  if (p.kind === 'resume') {
    if (!cat.moved && !cat.move) { cat.moved = true; wake(); say(L().catUp, 2600); hop(new THREE.Vector3(-.34, cat.home.pos.y, -.3), 1.3);
      return setTimeout(() => openViewer('resume'), 1500); }
    return openViewer('resume');
  }
  if (p.kind === 'personal') return say(typeof p.caption === 'function' ? p.caption() : p.caption, 6000);
  openViewer(p.kind === 'projector' ? (holoState.id || PROJECTS[0].id) : p.id);
}
// a hop, the way a cat does it: wakes, stands and stretches, turns, crouches, leaps, lands, settles back into a loaf
function hop(to, r1) { cat.move = { t0:now0(), from:cat.group.position.clone(), to, r0:cat.group.rotation.y, r1 }; }
const wrapAng = a => Math.atan2(Math.sin(a), Math.cos(a));
function catMove(now) {
  const m = cat.move, P = cat.parts, t = m.fixed ?? (now - m.t0) / 1000, sm = (a, b) => { const u = THREE.MathUtils.clamp((t - a) / (b - a), 0, 1); return u * u * (3 - 2 * u); };
  const head = Math.atan2(m.to.x - m.from.x, m.to.z - m.from.z);
  const yawA = m.r0 + wrapAng(head - m.r0), yawB = yawA + wrapAng(m.r1 - yawA);
  const stand = sm(.3, .75) - sm(1.55, 2.1);                 // legs out, then folded back under
  const crouch = sm(.8, .95) - sm(.95, 1.05), squash = sm(1.4, 1.48) - sm(1.48, 1.62);
  const air = THREE.MathUtils.clamp((t - 1.0) / .42, 0, 1), fly = air * air * (3 - 2 * air);
  const stretch = Math.sin(Math.PI * THREE.MathUtils.clamp((t - .35) / .4, 0, 1));   // front end down, rump up
  const lift = .042 * stand - .018 * crouch - .02 * squash;
  m.from.y = m.to.y = cat.home.pos.y;
  cat.group.position.lerpVectors(m.from, m.to, fly); cat.group.position.y = m.from.y + Math.sin(Math.PI * air) * .06;
  cat.group.rotation.y = THREE.MathUtils.lerp(m.r0, yawA, sm(.45, .95)) + (yawB - yawA) * sm(1.5, 2.1);
  P.torso.position.y = Math.max(0, lift);
  P.torso.rotation.x = .16 * stretch + (air > 0 && air < 1 ? THREE.MathUtils.lerp(-.28, .22, air) : 0) * Math.sin(Math.PI * air);
  P.torso.scale.set(1, 1 - .08 * squash - .05 * crouch + .04 * stand * (air > 0 && air < 1 ? 1 : 0), 1 + .06 * Math.sin(Math.PI * air));
  P.tailGroup.rotation.x = -.25 * stand;
  const legLen = Math.max(0, lift) + .03 + (air > 0 && air < 1 ? .012 * Math.sin(Math.PI * air) : 0);
  P.legs.forEach((l, i) => { l.visible = stand > .02; l.userData.shin.scale.set(1, legLen, 1); l.rotation.x = (i < 2 ? -1 : 1) * .35 * Math.sin(Math.PI * air); });
  cat.base.copy(cat.group.position); shadowDirty = 2;
  if (t >= 2.1) { P.torso.position.y = 0; P.torso.rotation.x = 0; P.torso.scale.set(1, 1, 1); P.legs.forEach(l => l.visible = false); cat.group.position.y = cat.home.pos.y; cat.move = null; m.done?.(); }
}
// awake for ms: eyes open, head up and turned to you. Back on the resume it's 3.7 s: the 2.1 s hop, then a short look before he tucks in
const EARS = { fold:1.22, yaw:1.1 };
function wake(ms = 7000, shut = false) { cat.shut = shut; cat.awake = true; clearTimeout(cat.nap); cat.nap = setTimeout(() => cat.awake = false, ms); }
// three quick pets and he turns his head to you, eyes still shut, then settles back
function noticePets() { const n = now0(); cat.pets = (cat.pets || []).filter(t => n - t < 1600); cat.pets.push(n);
  if (cat.pets.length >= 3 && !cat.awake && !cat.move && !cat.moved) { cat.pets = []; wake(1600, true); } }
function petTap() { noticePets(); track('pet_cat'); cat.twitch = 1; cat.pet = Math.min(1, cat.pet + .7); cat.lastPet = now0() + 1400; if (!cat.purring) { cat.purring = true; purr(true); } say(L().catPet, 2600); }

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
function flyTo(to, ms, done) { fly = { from:{ pos:camState.pos.clone(), look:camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(.6).add(camera.position) }, to, t0:performance.now(), ms:reduceMotion ? 1 : ms, done }; }

// the viewer: fly square-on to the hologram, grow it to the window's shape, then lay the real page exactly over it
const viewer = document.getElementById('viewer'), vFrame = viewer.querySelector('.frame'), vStage = viewer.querySelector('.stage');
const vTitle = viewer.querySelector('.ti'), vOpen = viewer.querySelector('.open'), vSrc = viewer.querySelector('.src'), vRail = viewer.querySelector('.rail');
[...PROJECTS.filter(p => p.aside), ...PROJECTS.filter(p => !p.aside)].forEach(p => {   // comms first, so every path is reachable from here
  const b = document.createElement('button'); b.dataset.id = p.id; b.onclick = () => showProject(p.id); vRail.appendChild(b); });
const railLabels = () => vRail.querySelectorAll('button').forEach(b => { const p = byId(b.dataset.id); b.textContent = pname(p); });
let current = null;
function frameRect() {
  const mob = innerWidth < 700, w = mob ? innerWidth * .94 : Math.min(1180, innerWidth * .84), h = mob ? innerHeight * .8 : Math.min(760, innerHeight * .8);
  return { w, h, x:(innerWidth - w) / 2, y:(innerHeight - h) / 2 };
}
function focusView() {
  const r = frameRect(), W = .52, H = W * r.h / r.w;
  const c = new THREE.Vector3(0, HOLO.lift + H / 2, 0); projector.localToWorld(c);
  const n = new THREE.Vector3(0, 0, 1).applyQuaternion(projector.quaternion);
  const dist = (H / 2) / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / (r.h / innerHeight);
  return { r, W, H, pos:c.clone().addScaledVector(n, dist), look:c };
}
function placeFocus(snap) {
  const f = focusView(); Object.assign(vFrame.style, { left:f.r.x + 'px', top:f.r.y + 'px', width:f.r.w + 'px', height:f.r.h + 'px' });
  if (snap) { sizeHolo(f.W, f.H); camState.pos.copy(f.pos); camera.position.copy(f.pos); camera.lookAt(f.look); }
  return f;
}
function showProject(id) {
  select('project', id);
  const p = byId(id); holoShow(id); current = id; const l = L(), x = p[lang];
  vTitle.innerHTML = `<b>${pname(p)}</b>${x.tag ? `<span> — ${x.tag}</span>` : ''}`;
  const out = p.live || p.pdf || p.src;
  vOpen.hidden = !out; vOpen.href = out || '#'; vOpen.textContent = p.live ? l.open : p.pdf ? l.pdf : l.sourceGo;
  vSrc.hidden = !(p.live && p.src); vSrc.href = p.src || '#'; vSrc.textContent = l.source;
  viewer.querySelector('.x span').textContent = l.esc; vStage.dataset.linking = l.linking;
  vRail.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.id === id));
  vStage.classList.toggle('paper', !!p.page); vStage.scrollTop = 0;
  if (id === 'comms') vStage.innerHTML = `<div class="comms"><div class="hd">${l.commsHead}</div>${COMMS.map(c => `<a href="${c.href}" target="_blank" rel="me noopener"><span>${c.k}</span>${c.v}</a>`).join('')}</div>`;
  else if (p.page) vStage.innerHTML = `<img class="page" src="${p.page}" alt="${pname(p)}">`;
  else if (p.live) {
    if (vStage.querySelector('iframe')?.dataset.id === id) return;
    vStage.innerHTML = ''; const f = document.createElement('iframe'); f.src = p.live; f.title = p.name; f.dataset.id = id;
    f.onload = () => f.classList.add('ready'); vStage.appendChild(f);
  } else {
    vStage.innerHTML = `<div class="card ${p.img ? '' : 'noimg'}">${p.img ? `<img src="${p.img}" alt="">` : ''}<div><h3>${pname(p)}</h3><div class="t">${x.tag}</div><p>${x.d}</p>${p.src ? `<a class="go" href="${p.src}" target="_blank">${l.sourceGo}</a>` : ''}</div></div>`;
  }
}
function openViewer(id) {
  focused = true; hover = null; props.forEach(p => p.el && p.el.classList.remove('on', 'hot'));
  holoShow(id); const f = placeFocus(false);
  holoState.from = { w:projector.userData.plane.scale.x, h:projector.userData.plane.scale.y }; holoState.to = { w:f.W, h:f.H }; holoState.k = 0;
  document.body.classList.add('viewing');
  flyTo({ pos:f.pos, look:f.look }, 950, () => { holoState.to = null; showProject(id); viewer.classList.add('open'); });
}
function closeViewer() {
  if (!focused || fly) return;
  if (current === 'resume' && cat.moved) setTimeout(() => { if (cat.move || focused) return; wake(3700); cat.grump = true; say(L().catBack, 2600); hop(cat.home.pos.clone(), cat.home.rot); cat.moved = false; }, 1300); viewer.classList.remove('open'); document.body.classList.remove('viewing');
  setTimeout(() => { vStage.innerHTML = ''; current = null; }, 300);
  holoState.from = { w:projector.userData.plane.scale.x, h:projector.userData.plane.scale.y }; holoState.to = { w:HOLO.w, h:HOLO.h }; holoState.k = 0;
  look.yaw = look.ty = look.dy = 0; look.pitch = look.tp = look.dp = 0;
  flyTo({ pos:EYE.clone(), look:AIM.clone() }, 800, () => { holoState.to = null; sizeHolo(HOLO.w, HOLO.h); focused = false; holoShow(null); props.forEach(p => p.el && p.el.classList.add('on')); });
}
document.getElementById('openLog').onclick = () => openViewer(holoState.id && holoState.id !== 'resume' ? holoState.id : PROJECTS[0].id);
document.getElementById('openResume').onclick = () => openViewer('resume');

// 中文: every visible word flips, the way Mandopop does it to the rest of the web
function setLang(l) {
  lang = l; localStorage.setItem('lang', l); document.documentElement.lang = l === 'zh' ? 'zh-CN' : 'en';
  
  document.getElementById('openLog').textContent = L().projects; document.getElementById('openResume').textContent = L().resume; document.getElementById('lang').textContent = L().lang;
  document.getElementById('hint').textContent = portrait ? L().hintPhone : L().hintDesk;
  props.forEach(p => p.el && (p.el.classList.contains('on') ? typeTag(p) : (p.el.textContent = tagText(p))));
  railLabels(); redraw(holoTex); redraw(radioTex); dispatchEvent(new Event('langchange'));
  if (current) { const c = current; current = null; vStage.innerHTML = ''; showProject(c); }
}
document.getElementById('lang').onclick = () => setLang(lang === 'zh' ? 'en' : 'zh');
setLang(lang);
viewer.querySelector('.x').onclick = closeViewer;
viewer.addEventListener('click', e => { if (e.target === viewer) closeViewer(); });
addEventListener('keydown', e => { if (e.key === 'Escape') closeViewer(); });

// ================= input: mouse looks, touch drags, the phone tilts =================
const ray = new THREE.Raycaster(), mouse = new THREE.Vector2(9, 9), now0 = () => performance.now();
ray.params.Line.threshold = .002; ray.params.Points.threshold = .002;          // default is a whole metre: Mui's whiskers would catch every press
let pointerType = 'mouse', down = null, looked = false;
const lookedAround = () => { if (!looked) { looked = true; track('look_around'); } };
const UP = new THREE.Vector3(0, 1, 0), RIGHT = new THREE.Vector3(), ORB_AT = new THREE.Vector2(), ORB_OFF = new THREE.Vector3();
let lastPointer = -1e9, lastPick = 0; const lastView = new THREE.Matrix4();
function pick(x, y) { ray.setFromCamera(new THREE.Vector2(x, y), camera); for (const h of ray.intersectObjects(props.map(p => p.group), true)) { const p = h.object.userData.prop; if (p) return p; } return null; }
const ndc = e => [e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1];
canvas.addEventListener('pointerdown', e => { pointerType = e.pointerType; canvas.setPointerCapture(e.pointerId); down = { x:e.clientX, y:e.clientY, lx:e.clientX, ly:e.clientY, moved:0, dy:look.dy, dp:look.dp, pet:!focused && pick(...ndc(e)) === cat }; askTilt(); });
canvas.addEventListener('pointercancel', () => { down = null; });
addEventListener('pointermove', e => {
  pointerType = e.pointerType; [mouse.x, mouse.y] = ndc(e); lastPointer = performance.now();
  if (focused) return;
  if (down) {
    const dx = e.clientX - down.x, dyy = e.clientY - down.y; down.moved = Math.max(down.moved, Math.hypot(dx, dyy));
    if (down.pet) {                                                                                     // stroking Mui, not turning your head
      const mx = e.clientX - down.lx, my = e.clientY - down.ly; down.lx = e.clientX; down.ly = e.clientY;
      if (down.moved > 6 && Math.hypot(mx, my) > .5) {
        if (!down.stroked) { down.stroked = true; noticePets(); track('pet_cat'); }
        const r = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0), f = camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
        const w = r.multiplyScalar(mx).addScaledVector(f, -my).normalize().applyQuaternion(cat.group.quaternion.clone().invert());
        cat.petDir.lerp(w, .3).normalize(); cat.pet = Math.min(1, cat.pet + Math.hypot(mx, my) * .02); cat.lastPet = now0();
        if (!cat.purring) { cat.purring = true; purr(true); say(L().catPet, 2600); hideHint(); }
      }
    } else { if (down.moved > 8) lookedAround(); look.dy = down.dy + dx / innerWidth * 2.4; look.dp = down.dp + dyy / innerHeight * 1.4; }
  }
  if (e.pointerType === 'mouse') { look.ty = -mouse.x * .07; look.tp = mouse.y * .05; }      // gentle sway; drag or scroll to really look around
});
addEventListener('pointerup', e => {
  if (!down) return; const moved = down.moved, wasPet = down.pet; down = null;
  if (wasPet && moved > 8) return;
  if (focused || moved > 8 || e.target !== canvas) return;
  const p = pick(...ndc(e)); if (p) activate(p);
});
addEventListener('wheel', e => { if (focused || e.target !== canvas) return; look.dp += e.deltaY * .0009; look.dy -= e.deltaX * .0009; hideHint(); lookedAround(); }, { passive:true });
let tilt = null, tilt0 = null;
function askTilt() { if (tilt !== null) return; tilt = false; const D = window.DeviceOrientationEvent; if (D && D.requestPermission) D.requestPermission().then(r => { if (r === 'granted') tilt = true; }).catch(() => {}); else tilt = true; }
addEventListener('deviceorientation', e => {
  if (e.beta == null || focused || pointerType === 'mouse') return;
  if (!tilt0) tilt0 = { b:e.beta, g:e.gamma };
  look.ty = THREE.MathUtils.clamp(-(e.gamma - tilt0.g) / 60, -.15, .15); look.tp = THREE.MathUtils.clamp(-(e.beta - tilt0.b) / 70, -.1, .12);
});

// ================= the opening scan =================
const scanEl = document.getElementById('scan'); let scanStart = null, scanned = false;

// ================= loop =================
const clock = new THREE.Clock(), v = new THREE.Vector3(), dir = new THREE.Vector3();
let lastSlow = 0, frames = 0, ftAcc = 0, shadowDirty = 2;
renderer.shadowMap.needsUpdate = true;

function frame() {
  const dt = Math.min(clock.getDelta(), .05), t = clock.elapsedTime, now = performance.now();

  // adaptive resolution: if we can't hold ~40fps, render fewer pixels
  frames++; ftAcc += dt;
  if (frames === 90) { if (ftAcc / 90 > 1 / 48 && dpr > 1) { dpr = Math.max(1, dpr - .35); renderer.setPixelRatio(dpr); resize(); } frames = 0; ftAcc = 0; }

  // camera
  if (fly) {
    const k = Math.min(1, (now - fly.t0) / fly.ms), e = ease(k);
    camState.pos.lerpVectors(fly.from.pos, fly.to.pos, e); camState.look.lerpVectors(fly.from.look, fly.to.look, e);
    camera.position.copy(camState.pos); camera.lookAt(camState.look);
    if (k >= 1) { const d = fly.done; fly = null; d && d(); }
  } else if (!focused) {
    look.dy = THREE.MathUtils.clamp(look.dy, -LIM.yaw, LIM.yaw); look.dp = THREE.MathUtils.clamp(look.dp, -LIM.up, LIM.down);
    const ty = THREE.MathUtils.clamp(look.ty + look.dy, -LIM.yaw, LIM.yaw), tp = THREE.MathUtils.clamp(look.tp - look.dp, -LIM.down, LIM.up);
    const k = 1 - Math.pow(.002, dt); look.yaw += (ty - look.yaw) * k; look.pitch += (tp - look.pitch) * k;
    dir.subVectors(AIM, EYE).normalize();
    dir.applyAxisAngle(UP, look.yaw);
    const right = RIGHT.crossVectors(dir, UP).normalize(); dir.applyAxisAngle(right, look.pitch);
    camera.position.copy(EYE).add(v.set(look.yaw * -.04, look.pitch * .03, 0));
    camera.lookAt(v.copy(camera.position).add(dir));
    camState.pos.copy(camera.position);
  }

  // space
  sunDir.set(Math.cos(t * .03 + 1.2), .35, Math.sin(t * .03 + 1.2)).normalize();
  earthMesh.rotation.y = t * .006; clouds.rotation.y = t * .0078;
  updateBalloons(dt);

  // hover
  const viewMoved = !camera.matrixWorld.equals(lastView); lastView.copy(camera.matrixWorld);
  if (!focused && pointerType === 'mouse' && (lastPointer > lastPick || viewMoved)) { lastPick = now; const p = pick(mouse.x, mouse.y); if (p !== hover && !(hover && hover.el && hover.el.matches(':hover'))) hover = p; }
  canvas.style.cursor = down?.pet ? 'grabbing' : hover === cat ? 'grab' : hover && opens(hover) ? 'pointer' : 'default';
  if (hover !== lastHover) { lastHover = hover; const line = hover && !focused && hoverLine(hover); if (line) say(line, 0); else unsay(); }
  props.forEach(p => {
    const target = (p === hover && !p.noLift) ? 1 : 0, prev = p.lift;
    p.lift += (target - p.lift) * (1 - Math.pow(.0005, dt));
    if (Math.abs(p.lift - prev) > 1e-4) shadowDirty = 2;
    if (!p.noLift && p !== cat) p.group.position.y = p.base.y + p.lift * .015;
    if (p.el) { const hot = p === hover; if (hot && !p.el.classList.contains('hot') && document.body.classList.contains('calm')) typeTag(p); p.el.classList.toggle('hot', hot); }
    if (p === props[0]) { const h = hover && glows.includes(hover) ? [hover.group] : []; if (auraHot.selectedObjects[0] !== h[0]) { auraHot.selectedObjects = h; auraHot.visibleEdgeColor.set(hover && opens(hover) ? HOLO_HEX : '#ffd9a8'); }
      auraHot.enabled = !focused && auraHot.selectedObjects.length > 0; }
  });

  // hologram: shows whatever project you're over, idles on the list
  if (!focused) {
    const want = hover && byId(hover.id) ? hover.id : (hover && hover.kind === 'projector' ? holoState.id : null);
    if (want !== holoState.id) { clearTimeout(holoState.idle); if (want) holoShow(want); else holoState.idle = setTimeout(() => !hover && holoShow(null), 1400); }
  }
  holoState.flick = Math.max(0, holoState.flick - dt * 3);
  if (holoState.to) {
    holoState.k = fly ? ease(Math.min(1, (now - fly.t0) / fly.ms)) : 1;
    sizeHolo(THREE.MathUtils.lerp(holoState.from.w, holoState.to.w, holoState.k), THREE.MathUtils.lerp(holoState.from.h, holoState.to.h, holoState.k));
  }
  holoU.time.value = t; holoU.flick.value = holoState.flick;
  holoU.glow.value += (((hover && (byId(hover.id) || hover.kind === 'projector')) || focused ? 1 : .6) - holoU.glow.value) * .08;
  holoU.fade.value += ((viewer.classList.contains('open') ? 0 : 1) - holoU.fade.value) * .15;

  // orb
  orb.position.y = DESK_Y + .1 + Math.sin(t * 1.3) * .006;
  {
    const plane = orb.userData.plane; plane.quaternion.copy(camera.quaternion);
    v.copy(orb.position).project(camera);
    const live = !coarse && performance.now() - lastPointer < 4000;        // your cursor if it's moving, else you
    const target = ORB_AT.set(THREE.MathUtils.clamp(((live ? mouse.x : 0) - v.x) * 1.6, -1, 1), THREE.MathUtils.clamp(((live ? mouse.y : 0) - v.y) * 1.6, -1, 1));
    const dist = camera.position.distanceTo(orb.position), px = glitch.side / dist / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * renderer.domElement.height / 2;
    const hot = !!(hover && hover.id === 'glitch');
    if (hot && !orb.userData.hot) glitch.beep(soundOn && actx && actx.state === 'running' ? actx : null, actx?.destination);
    orb.userData.hot = hot;
    const m = glitch.step(dt, { target, hovered:hot, pxPerItem:px });
    plane.position.copy(ORB_OFF.set(m.x, m.y, 0).applyQuaternion(camera.quaternion));
    plane.scale.setScalar(m.k); plane.rotateZ(m.rot);
    orb.userData.light.color.setRGB(glitch.U.primary.value.x, glitch.U.primary.value.y, glitch.U.primary.value.z);
  }

  // Mui: breathes, wakes, leans into a pet
  {
    const P = cat.parts, was = cat.wake;
    cat.wake += ((cat.awake ? 1 : 0) - cat.wake) * (1 - Math.pow(.05, dt));
    if (!down?.pet) cat.pet = Math.max(0, cat.pet - dt * .9);
    if (cat.move) catMove(now);
    if (cat.purring && now - cat.lastPet > 450) { cat.purring = false; purr(false); }
    const br = Math.sin(t * (cat.pet > .1 ? 2.1 : 1.35));
    P.body.scale.set(1 + br * .012, 1 + br * .032 + cat.pet * .035, 1 + br * .012);
    P.bodyShells.forEach(m => m.scale.set(P.body.scale.x, P.body.scale.y * (1 + m.userData.k * .01 * br), P.body.scale.z));
    cat.shells.forEach(m => m.position.copy(m.userData.base).addScaledVector(cat.petDir, cat.pet * .007 * m.userData.k * m.userData.k));
    P.headPivot.quaternion.slerpQuaternions(P.qSleep, P.qAwake, ease(Math.min(1, cat.wake)));
    P.look(cat.shut ? 0 : ease(Math.min(1, cat.wake))); P.whiskers.material.opacity = .32 + .3 * cat.wake;
    cat.twitch = Math.max(0, cat.twitch - dt * 2.5);
    P.ears.forEach((m, i) => m.rotation.x = (m.userData.rx0 ?? -.15) - .4 * cat.pet + (i ? Math.sin(t * 38) * .35 * cat.twitch : 0));
    // airplane ears: moved off his spot and back, he lands with them flat out sideways for the look he gives you, and lets them up as he tucks in
    if (!cat.awake) cat.grump = false;
    const flat = cat.grump && !(cat.move && (cat.move.fixed ?? (now - cat.move.t0) / 1000) < 1.5), was2 = cat.plane || 0;
    cat.plane = THREE.MathUtils.clamp(was2 + (flat ? dt : -dt) / .25, 0, 1);
    if (cat.plane !== was2) shadowDirty = 2;
    const ap = ease(cat.plane); P.ears.forEach((m, i) => { m.rotation.order = 'YXZ'; m.rotation.y = (i ? -1 : 1) * EARS.yaw * ap; m.rotation.x -= EARS.fold * ap; });   // folded back about the base, then swung out to the side
    P.tailGroup.rotation.y = Math.sin(t * .9) * .03 + Math.sin(t * 3.2) * .07 * cat.pet;
    if (cat.pet > .005 || Math.abs(cat.wake - was) > .001) shadowDirty = 2;
  }

  { const k = (now / 1000 % 2.6) / 2.6; if ((k < .2 || k > .8) && now - lastSlow > 50) { lastSlow = now; redraw(radioTex); } }   // repaint the radio only while a word fades
  shodanFlicker(t);

  // tags + scan
  if (scanStart === null && now > 700) { scanStart = now; scanEl.style.opacity = 1; }
  const scanY = scanStart === null ? -1 : (now - scanStart) / 1300 * innerHeight;
  if (scanStart !== null && !scanned) { scanEl.style.transform = `translateY(${scanY}px)`; if (scanY > innerHeight) { scanned = true; scanEl.style.opacity = 0; if (!coarse) setTimeout(() => document.body.classList.add('calm'), 4500); } }
  props.forEach(p => {
    if (!p.el) return;
    const wp = p.group.getWorldPosition(v); wp.y += p.anchorY; if (p.tagX) wp.x += p.tagX; if (p.tagZ) wp.z += p.tagZ; wp.project(camera);
    const x = (wp.x + 1) / 2 * innerWidth, y = (1 - wp.y) / 2 * innerHeight;
    const off = wp.z > 1 || x < 30 || x > innerWidth - 30 || y < 70 || y > innerHeight - 20;
    if (off !== p.elOff) { p.elOff = off; p.el.style.visibility = off ? 'hidden' : 'visible'; }
    if (!off) { const at = `translate(${x.toFixed(1)}px,${(y - 10).toFixed(1)}px) translate(-50%,-100%)`; if (at !== p.elAt) { p.elAt = at; p.el.style.transform = at; } }   // compositor-only moves, and only when they moved
    if (!focused && scanY > y && !p.el.classList.contains('on')) { p.el.classList.add('on'); typeTag(p); }
  });

  if (shadowDirty > 0) { renderer.shadowMap.needsUpdate = true; shadowDirty--; }
  grain.uniforms.time.value = t % 100;
  if (window.dbgCam) { camera.position.copy(window.dbgCam.p); camera.lookAt(window.dbgCam.l); }
  composer.render();
  requestAnimationFrame(frame);
}
await loaded(1);
// compile every shader and upload every texture now, including what sits behind you, so the first look around doesn't hitch
scene.traverse(o => { for (const m of [o.material].flat()) if (m) for (const v of Object.values(m)) if (v?.isTexture) renderer.initTexture(v); });
renderer.compile(scene, camera);
requestAnimationFrame(frame);
requestAnimationFrame(() => requestAnimationFrame(() => boot.classList.add('done')));   // lift the veil once the room has drawn
if (Q.has('debug')) window.dbg = { renderer, composer, holoShow, holoTex, holoState, hopTest:() => { hop(new THREE.Vector3(-.34, cat.home.pos.y, -.3), 1.3); cat.move.frozen = true; }, hopAt:t => { if (cat.move) cat.move.fixed = t; }, THREE, camera, cat, EARS, look, scene, props, bPts, bPos, earthMesh, updateBalloons, balloons, get state() { return { focused, fly:!!fly, down } } };
