// one minified bundle in dist/, three.js included, so the page needs no CDN and no chain of module requests
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs';

rmSync('dist', { recursive:true, force:true }); mkdirSync('dist/draco', { recursive:true });
await build({ entryPoints:['scene.js'], bundle:true, minify:true, format:'esm', target:'es2022', outfile:'dist/scene.js', legalComments:'none',
  define:{ DRACO_PATH:'"draco/"' } });
cpSync('node_modules/three/examples/jsm/libs/draco/gltf/draco_decoder.wasm', 'dist/draco/draco_decoder.wasm');
cpSync('node_modules/three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js', 'dist/draco/draco_wasm_wrapper.js');
for (const f of readdirSync('.')) if (/\.(glb|webp|png|jpg|pdf|ico|svg)$/.test(f) || ['CNAME', '.nojekyll', 'robots.txt'].includes(f)) cpSync(f, `dist/${f}`);
writeFileSync('dist/index.html', readFileSync('index.html', 'utf8').replace(/<script type="importmap">.*?<\/script>\n?/s, ''));
