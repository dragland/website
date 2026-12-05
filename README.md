# davy.computer

A seated view of a small observation deck: a desk under a porthole, where the things on it are the projects. A static site (HTML, ES modules, three.js), meant for GitHub Pages at davy.computer.

## Run it locally

```sh
python3 -m http.server 8765
```

Open http://127.0.0.1:8765/ (add `?debug=1` for the `window.dbg` hooks). This serves the source as-is, with three.js from a CDN.

## Build and deploy

```sh
npm ci && npm run build
```

`build.mjs` bundles and minifies everything into `dist/` (three.js and the Draco decoder included, no CDN). `.github/workflows/pages.yml` runs that build and publishes `dist/` to GitHub Pages; it is manual-only until the site goes live.

## Files

- `index.html`: the page, the overlay UI and its styles
- `scene.js`: the room, the props, hover subtitles, the hologram and the project viewer
- `content.js`: every visible word in English and Chinese, and the project list
- `glitchorb.js`: the glitch orb shader
- `props.glb`: props modelled in Blender. Rebuild with `BUST_OBJ=/path/to/head-scan.obj blender -b --python blender/build.py`; the bust comes from a 3D scan that isn't in the repo. `-- --only miata` builds one prop into /tmp and needs no scan
- `rover.glb`: Curiosity, from NASA/JPL-Caltech's public model, simplified, with 256px WebP textures, Draco-compressed (`gltf-transform optimize --compress draco --simplify-ratio 0.5 --texture-compress webp --texture-size 256`)
- `resume.pdf`, `resume.webp`: copied by hand from the resume repo when it changes (then `magick resume.webp -resize 1024x -quality 82 resume_desk.webp` for the copy on the desk)

## Credits

SHODAN's face is from System Shock (remake), © Nightdive Studios, used as an homage and credited on screen. Curiosity model: NASA/JPL-Caltech. Social icons: Simple Icons (CC0).
