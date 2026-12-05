# davy.computer

A static three.js site. A push to `main` is a release, because the Pages workflow builds `dist/` and deploys it to davy.computer.

## Run and check
- `python3 -m http.server 8765` serves the source, with three.js from the CDN importmap. `npm run build` bundles everything into `dist/` with no CDN. Check performance and the boot fallback against `dist/`.
- Query flags: `?debug` exposes `window.dbg` (and `window.dbgCam` to pin the camera), `?lang=zh`, `?holo=pink|green|cyan|violet`, `?bloom=0`, `?collar=0`.
- There is no test suite. Check in headless Chromium: wait for `#boot.done`, fail on page errors, and load a portrait phone viewport too.

## Content
- Every visible word is in `content.js`, in English and Chinese with matching keys. The house style is the comment above `T`.
- No invented lore. Never make up cabin numbers, codes or facts; use real facts or plain generic text.
- A project is a `PROJECTS` entry plus an `addProp({ id })` with the same id in `scene.js`. Its label, viewer page, rail button, hologram and analytics all follow from the id. A prop that emits light passes `selfLit:true`, which drops its shadows and hover glow.

## Constraints
- Most visitors arrive on phones from X, so keep the site light. `coarse` devices get smaller textures and GPU buffers, and no change should add an order of magnitude of triangles or bytes.
- Shadows re-render only when `shadowDirty` is bumped. Code that moves a shadow caster must bump it.
- The Earth, environment and shadow bakes run once, so a lost WebGL context reloads the page.
- A failure before `#boot.done` (an asset, WebGL, a script error) shows the fallback defined in `index.html`. Boot assets must reject when they fail to load; only `rover.glb` is optional.
- The analytics contract is the comment above the gtag snippet in `index.html`. Tracking runs only on the davy.computer hostname, with no consent banner by the owner's choice.

## Assets
- `blender/build.py` makes `props.glb` and `cat_*.webp`; usage is in its header. A full build needs a head scan that isn't in the repo. To change one prop, build it with `--only`, then splice its nodes into `props.glb` and keep the other nodes' Draco buffers byte for byte. `scene.js` finds meshes by node name.
- `rover.glb` is NASA/JPL-Caltech's Curiosity: `gltf-transform optimize <src>.glb rover.glb --compress draco --simplify-ratio 0.5 --texture-compress webp --texture-size 256`.
- `resume.pdf` and `resume.webp` are copied by hand from the private `dragland/resume` repo. `resume_desk.webp` is `magick resume.webp -resize 1024x -quality 82 resume_desk.webp`.
