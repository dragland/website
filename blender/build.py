# Builds the desk props for davy.computer and exports them to props.glb.
#   BUST_OBJ=/path/to/head-scan.obj blender -b --python blender/build.py -- [--only miata,heart] [--preview out.png]
#   The bust needs BUST_OBJ (the scan isn't in the repo); --only without 'bust' builds without it.
# Everything is authored in three.js coordinates (y up, +z toward the viewer) through T();
# the glTF exporter turns Blender's z-up back into that.
import bpy, bmesh, math, random, sys, os
from mathutils import Vector, Matrix

random.seed(7)
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'props.glb')
args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
PREVIEW = args[args.index('--preview') + 1] if '--preview' in args else None
ONLY = args[args.index('--only') + 1].split(',') if '--only' in args else None
ROOT = os.path.dirname(OUT)
if ONLY: OUT = '/tmp/props_only.glb'

def T(x, y, z): return Vector((x, -z, y))            # three -> blender
def F(v): return (v.x, v.z, -v.y)                    # blender -> three
def srgb(h):
    h = h.lstrip('#'); c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return [x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4 for x in c]
def mix(a, b, t): return [a[i] + (b[i] - a[i]) * t for i in range(3)]
def sstep(a, b, x): t = min(1, max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
col = scene.collection
made = []

def link(o): col.objects.link(o); return o
def activate(o):
    bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active = o

def metaball(name, balls, res=.0022, thresh=.6):
    mb = bpy.data.metaballs.new(name); mb.resolution = res; mb.render_resolution = res; mb.threshold = thresh
    o = link(bpy.data.objects.new(name, mb))
    for p, r in balls:
        e = mb.elements.new(); e.co = p; e.radius = abs(r); e.stiffness = 2.0; e.use_negative = r < 0
    activate(o); bpy.ops.object.convert(target='MESH')
    m = bpy.context.view_layer.objects.active; m.name = name; return m

def mod(o, kind, **kw):
    m = o.modifiers.new(kind.lower(), kind)
    for k, v in kw.items(): setattr(m, k, v)
    activate(o); bpy.ops.object.modifier_apply(modifier=m.name)

def smooth_shade(o):
    for p in o.data.polygons: p.use_smooth = True

def paint(o, fn, name='col'):
    me = o.data
    attr = me.color_attributes.get(name) or me.color_attributes.new(name, 'FLOAT_COLOR', 'POINT')
    me.color_attributes.active_color = attr
    for v in me.vertices:
        c = fn(Vector(F(v.co)), Vector(F(v.normal)))
        attr.data[v.index].color = (c[0], c[1], c[2], 1)
    return attr

def bake_ao(objs, ground=True, samples=48, strength=.85):
    """Ambient occlusion baked into each object's vertex colours (multiplied into 'col')."""
    scene.render.engine = 'CYCLES'; scene.cycles.samples = samples; scene.cycles.device = 'CPU'
    plane = None
    if ground:
        bpy.ops.mesh.primitive_plane_add(size=2, location=(0, 0, 0)); plane = bpy.context.active_object
    mat = bpy.data.materials.get('bake') or bpy.data.materials.new('bake')
    for o in objs:
        if not o.data.materials: o.data.materials.append(mat)
        me = o.data; ao = me.color_attributes.new('ao', 'FLOAT_COLOR', 'POINT'); me.color_attributes.active_color = ao
        activate(o); bpy.ops.object.bake(type='AO', target='VERTEX_COLORS')
        c = me.color_attributes['col']
        for i in range(len(me.vertices)):
            a = ao.data[i].color[0]; k = 1 - strength * (1 - a)
            cc = c.data[i].color; c.data[i].color = (cc[0] * k, cc[1] * k, cc[2] * k, 1)
        me.color_attributes.remove(ao); me.color_attributes.active_color = me.color_attributes['col']
    if plane: bpy.data.objects.remove(plane)

def finish(o, name, faces=None):
    if faces and len(o.data.polygons) > faces:
        mod(o, 'DECIMATE', ratio=faces / len(o.data.polygons))
    smooth_shade(o); o.name = name; o.data.name = name; made.append(o); return o

def uv(o, scale=1.0):
    activate(o); bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=.004); bpy.ops.object.mode_set(mode='OBJECT')

# ------------------------------------------------------------------ fur: baked to a texture, the way game cats do it
def atlas(o, rect):
    uv(o); u0, v0, su, sv = rect
    for l in o.data.uv_layers.active.data: l.uv = (u0 + l.uv[0] * su, v0 + l.uv[1] * sv)

def bake_fur(parts, name, size=2048):
    """Coat colours (vertex 'col') times combed fur strands -> albedo; the strands' relief -> tangent normal map."""
    scene.render.engine = 'CYCLES'; scene.cycles.samples = 4
    alb = bpy.data.images.new(name + '_albedo', size, size); nrm = bpy.data.images.new(name + '_normal', size, size)
    nrm.colorspace_settings.name = 'Non-Color'
    mat = bpy.data.materials.new('fur'); mat.use_nodes = True; nt = mat.node_tree; N, Lk = nt.nodes, nt.links.new
    bsdf = N['Principled BSDF']; vc = N.new('ShaderNodeVertexColor'); vc.layer_name = 'col'; tc = N.new('ShaderNodeTexCoord')
    def noise(scale, detail):       # stretched along the body (blender y = three -z): hairs lie head to tail
        mp = N.new('ShaderNodeMapping'); mp.inputs['Scale'].default_value = scale; Lk(tc.outputs['Object'], mp.inputs['Vector'])
        nz = N.new('ShaderNodeTexNoise'); nz.inputs['Scale'].default_value = 1; nz.inputs['Detail'].default_value = detail; nz.inputs['Roughness'].default_value = .55
        Lk(mp.outputs['Vector'], nz.inputs['Vector']); return nz.outputs['Fac']
    def math_(op, a, b, c=None):
        m = N.new('ShaderNodeMath'); m.operation = op
        for i, x in enumerate((a, b, c)):
            if x is None: continue
            if isinstance(x, (int, float)): m.inputs[i].default_value = x
            else: Lk(x, m.inputs[i])
        return m.outputs[0]
    h = math_('MULTIPLY_ADD', noise((1100, 150, 1100), 1), .55, math_('MULTIPLY', noise((260, 50, 260), 3), .45))
    mr = N.new('ShaderNodeMapRange'); mr.inputs[1].default_value = .34; mr.inputs[2].default_value = .66; Lk(h, mr.inputs[0]); hc = mr.outputs[0]
    shade = math_('MULTIPLY_ADD', hc, .46, .7)                      # roots darker, tips lighter
    mix = N.new('ShaderNodeMix'); mix.data_type = 'RGBA'; mix.blend_type = 'MULTIPLY'; mix.inputs[0].default_value = 1
    Lk(vc.outputs['Color'], mix.inputs[6]); Lk(shade, mix.inputs[7]); Lk(mix.outputs[2], bsdf.inputs['Base Color'])
    bump = N.new('ShaderNodeBump'); bump.inputs['Strength'].default_value = .8; bump.inputs['Distance'].default_value = .0005
    Lk(hc, bump.inputs['Height']); Lk(bump.outputs['Normal'], bsdf.inputs['Normal'])
    img = N.new('ShaderNodeTexImage'); N.active = img
    bpy.ops.object.select_all(action='DESELECT')
    for o, rect in parts: atlas(o, rect); o.data.materials.clear(); o.data.materials.append(mat)
    bpy.ops.object.select_all(action='DESELECT')
    for o, _ in parts: o.select_set(True)
    bpy.context.view_layer.objects.active = parts[0][0]
    img.image = alb; bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}, target='IMAGE_TEXTURES', margin=8, use_clear=True)
    img.image = nrm; bpy.ops.object.bake(type='NORMAL', normal_space='TANGENT', target='IMAGE_TEXTURES', margin=8, use_clear=True)
    for im, kind in ((alb, 'albedo'), (nrm, 'normal')):
        png = '/tmp/%s_%s.png' % (name, kind); im.filepath_raw = png; im.file_format = 'PNG'; im.save()
        os.system('magick %s %s -quality %d %s' % (png, '' if kind == 'albedo' else '-resize 50%', 82 if kind == 'albedo' else 88, os.path.join(ROOT, '%s_%s.webp' % (name, kind))))

# ------------------------------------------------------------------ Mui
def build_cat():
    R0, SPAN = .052, math.pi * 1.38
    def bodyR(u): return (.054 - .02 * sstep(.2, 1, u) + .008 * math.exp(-(((u - .16) / .14) ** 2))) * max(.25, sstep(0, .12, u) ** .5)
    def spine(u):
        th = u * SPAN; R = R0 - .008 * u; r = bodyR(u)
        return T(math.cos(th) * R, r * .72, math.sin(th) * R)
    balls = []
    N = 34
    for i in range(N + 1):
        u = i / N; balls.append((spine(u), bodyR(u) * 1.22))
    # a rounder haunch on the outside of the rump, shoulders under the head
    balls.append((T(.07, .028, -.01), .042))
    body = metaball('cat_body', balls)
    # flat where it rests; slightly loaf-squashed
    for v in body.data.vertices:
        v.co.z *= .74
        if v.co.z < .0015: v.co.z = .0015
    mod(body, 'SMOOTH', factor=.6, iterations=6)

    def tailSpine(u):
        th = -u * math.pi * .6; R = .104 - .012 * u
        return T(math.cos(th) * R, .0155 - .004 * u, math.sin(th) * R)
    tail = metaball('cat_tail', [(tailSpine(i / 26), .022 * (1 - .4 * i / 26)) for i in range(27)])
    for v in tail.data.vertices:
        if v.co.z < .0015: v.co.z = .0015
    mod(tail, 'SMOOTH', factor=.6, iterations=4)

    # head in its own frame: face toward +z, ears up
    hb = [(T(0, 0, 0), .05), (T(0, .006, -.012), .046),
          (T(-.009, -.013, .03), .016), (T(.009, -.013, .03), .016), (T(0, -.02, .024), .014),   # whisker pads, chin
          (T(0, -.003, .036), .009)]                                                            # nose bridge
    head = metaball('cat_head', hb, res=.0016)
    ears = []
    for side in (-1, 1):                                                # ears: a cupped, rounded-tip triangle with real thickness
        bm = bmesh.new(); S, Tn = 10, 8; grid = []
        for i in range(S + 1):
            sv = i / S; row = []
            for j in range(Tn + 1):
                tv = j / Tn * 2 - 1; w = .0165 * (1 - sv) ** .85 + .0015
                row.append(bm.verts.new(T(tv * w, sv * .034, -.006 * (1 - tv * tv) * (1 - sv * .6) + .004 * sv)))
            grid.append(row)
        for i in range(S):
            for j in range(Tn): bm.faces.new((grid[i][j], grid[i][j + 1], grid[i + 1][j + 1], grid[i + 1][j]))
        me = bpy.data.meshes.new('ear'); bm.to_mesh(me); ear = link(bpy.data.objects.new('ear', me))
        mod(ear, 'SOLIDIFY', thickness=.0026, offset=0)
        mod(ear, 'SUBSURF', levels=2)
        def coatEar(p, n): return mix(srgb('#e6c29c'), srgb('#d9a196'), sstep(.1, .7, n.z) * sstep(.003, .015, p.y) * .85)
        paint(ear, coatEar)
        # sit on the head, splayed outward and tipped back a little
        rot = Matrix.Rotation(-side * .42, 4, T(0, 0, 1)) @ Matrix.Rotation(-.18, 4, T(1, 0, 0))
        ear.matrix_world = Matrix.Translation(T(side * .02, .026, -.004)) @ rot
        ears.append(ear)
    mod(head, 'REMESH', mode='VOXEL', voxel_size=.0014)
    mod(head, 'SMOOTH', factor=.5, iterations=4)

    apricot, saddle, cream, stripe, pink = srgb('#ebcaa5'), srgb('#d9ac80'), srgb('#f6e6d0'), srgb('#c99668'), srgb('#d9a196')
    def coatBody(p, n):
        th = math.atan2(p.z, p.x); radial = Vector((math.cos(th), 0, math.sin(th)))
        up = n.y; inward = -n.dot(radial)
        c = mix(apricot, saddle, sstep(.35, .95, up) * .55)
        s = math.sin(th * 15 + math.sin(th * 3) * .8)
        c = mix(c, stripe, sstep(.55, .95, s) * sstep(.25, .8, up) * .45)
        c = mix(c, cream, max(sstep(-.05, -.6, up), sstep(.35, .85, inward) * .8))
        return c
    paint(body, coatBody)
    def coatTail(p, n):
        th = math.atan2(p.z, p.x); c = mix(apricot, saddle, sstep(.2, .9, n.y) * .4)
        return mix(c, stripe, sstep(.5, .95, math.sin(th * 13)) * .5)
    paint(tail, coatTail)
    def coatHead(p, n):
        c = mix(apricot, saddle, sstep(.4, 1, n.y) * .35)
        if p.y > .012 and p.z > -.005 and abs(p.x) < .016: c = mix(c, stripe, sstep(.55, .95, math.sin(p.x * 900)) * .5)   # forehead "M"
        c = mix(c, cream, sstep(.005, .03, p.z) * sstep(.0, -.02, p.y) * .95 + sstep(-.01, -.03, p.y) * .5)                  # muzzle, chin
        if p.y > .02 and n.z > .2: c = mix(c, pink, sstep(.2, .8, n.z) * sstep(.02, .035, p.y) * .8)                          # inner ears
        return c
    paint(head, coatHead)
    bake_ao([body, tail])
    bake_ao([head], ground=False, strength=.6)
    for o in (body, tail, head): uv(o)
    finish(body, 'cat_body', 14000); finish(tail, 'cat_tail', 4000); finish(head, 'cat_head', 7000)
    for side, e in zip((-1, 1), ears): uv(e); finish(e, 'cat_ear_l' if side < 0 else 'cat_ear_r')



# ------------------------------------------------------------------ Mui, loafing (his birthday-candle pose): head up, eyes shut, paws tucked, tail along his side
def catmull(pts, n):
    out = []
    for i in range(n + 1):
        t = i / n * (len(pts) - 1); k = min(int(t), len(pts) - 2); f = t - k
        p0, p1, p2, p3 = pts[max(k - 1, 0)], pts[k], pts[k + 1], pts[min(k + 2, len(pts) - 1)]
        out.append(.5 * ((2 * p1) + (-p0 + p2) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (-p0 + 3 * p1 - 3 * p2 + p3) * f * f * f))
    return out

PIVOT = (0, .095, .075)          # the neck joint the head turns around (cat-local)
EYES = [(-.0165, .02, .047), (.0165, .02, .047)]
NOSE = (0, .006, .057)
HS = .72                       # head built at a comfortable working size, then scaled to the body

def build_cat2():
    balls = []
    for z in (-.075, -.045, -.015, .015, .04): balls.append((T(0, .046, z), .085))                     # torso
    for sx in (-1, 1):
        balls.append((T(sx * .036, .042, -.062), .062))                                                 # haunches
        balls.append((T(sx * .03, .05, .03), .052))                                                     # shoulders
        balls.append((T(sx * .022, .013, .094), .028)); balls.append((T(sx * .023, .011, .11), .021))     # tucked front paws, mittens peeking out
        balls.append((T(sx * .025, .084, .018), .03))                                                    # shoulder blades
        balls.append((T(sx * .046, .01, -.03), .034))                                                   # folded hind legs
    balls += [(T(0, .05, .062), .06), (T(0, .085, .066), .05)]                                         # chest, neck
    body = metaball('cat_body', balls, res=.002)
    for v in body.data.vertices:
        if v.co.z < .0015: v.co.z = .0015
    mod(body, 'SMOOTH', factor=.5, iterations=5)

    path = [Vector(p) for p in [(-.012, .02, -.105), (-.05, .016, -.092), (-.074, .014, -.04), (-.074, .012, .02), (-.058, .012, .07), (-.03, .011, .1)]]
    tp = catmull(path, 40)
    tail = metaball('cat_tail', [(T(p.x, p.y, p.z), .034 - .012 * i / 40) for i, p in enumerate(tp)], res=.0018)
    for v in tail.data.vertices:
        if v.co.z < .0015: v.co.z = .0015
    mod(tail, 'SMOOTH', factor=.5, iterations=4)

    hb = [(T(0, .026, .008), .072), (T(0, .036, -.006), .06)]                                          # cranium
    for sx in (-1, 1):
        hb += [(T(sx * .024, .008, .02), .046),                                                         # cheeks
               (T(sx * .0095, -.002, .045), .024),                                                      # whisker pads
               (T(sx * .015, .031, .034), .026),                                                        # brow
               (T(sx * .0165, .02, .052), -.014)]                                                       # eye sockets
    hb += [(T(0, -.011, .04), .022), (T(0, .011, .05), .018), (T(0, .004, .056), .011)]                # chin, nose bridge, nose
    head = metaball('cat_head', hb, res=.0012)
    mod(head, 'SMOOTH', factor=.4, iterations=3)

    ears = []
    for side in (-1, 1):
        bm = bmesh.new(); S, Tn = 10, 8; grid = []
        for i in range(S + 1):
            sv = i / S; row = []
            for j in range(Tn + 1):
                tv = j / Tn * 2 - 1; w = .025 * (1 - sv) ** .8 + .0015
                row.append(bm.verts.new(T(tv * w, sv * .05, -.009 * (1 - tv * tv) * (1 - sv * .5) + .004 * sv)))
            grid.append(row)
        for i in range(S):
            for j in range(Tn): bm.faces.new((grid[i][j], grid[i][j + 1], grid[i + 1][j + 1], grid[i + 1][j]))
        ear = obj_from_bm(bm, 'ear'); mod(ear, 'SOLIDIFY', thickness=.0028, offset=0); mod(ear, 'SUBSURF', levels=2)
        def coatEar(p, n): return mix(srgb('#e3bd94'), srgb('#d99c92'), sstep(.1, .7, n.z) * sstep(.006, .022, p.y) * sstep(.024, .012, abs(p.x) + p.y * .3) * .9)
        paint(ear, coatEar)
        ear.matrix_world = Matrix.Translation(T(side * .027, .044, -.004)) @ Matrix.Rotation(-side * .36, 4, T(0, 0, 1)) @ Matrix.Rotation(-.12, 4, T(1, 0, 0))
        ears.append(ear)

    apricot, saddle, cream, stripe, pink, lid = srgb('#ebc7a0'), srgb('#d6a678'), srgb('#f1dcc0'), srgb('#a9653a'), srgb('#d48f86'), srgb('#4e3224')
    def coatBody(p, n):
        c = mix(apricot, saddle, sstep(.3, .95, n.y) * .55)
        side = sstep(.1, .5, abs(n.x)) + sstep(.5, .9, n.y)
        c = mix(c, stripe, sstep(.45, .95, math.sin(p.z * 105 + math.sin(p.y * 50) * .9)) * min(1, side) * .8)
        c = mix(c, stripe, sstep(.8, .97, n.y) * sstep(.5, .9, math.sin(p.z * 70)) * .5)                  # darker along the spine
        c = mix(c, cream, max(sstep(-.15, -.55, n.y), sstep(.045, .075, p.z) * sstep(.075, .03, p.y), sstep(.088, .1, p.z) * sstep(.035, .02, p.y)))   # cream chest and mittens
        return c
    paint(body, coatBody)
    def coatTail(p, n):
        c = mix(apricot, saddle, sstep(.2, .9, n.y) * .4)
        return mix(c, stripe, sstep(.45, .95, math.sin((p.z + p.x * .6) * 130)) * .85)
    paint(tail, coatTail)
    def coatHead(p, n):
        c = mix(apricot, saddle, sstep(.4, 1, n.y) * .35)
        if p.y > .028 and p.z > .0 and abs(p.x) < .02: c = mix(c, stripe, sstep(.5, .95, math.sin(p.x * 780 + 1.6)) * .85)       # the forehead M
        if abs(p.x) > .022 and p.z > .015: c = mix(c, stripe, sstep(.6, .95, math.sin(p.y * 600)) * .6)                           # cheek lines
        c = mix(c, cream, sstep(.032, .048, p.z) * sstep(.014, .0, p.y) + sstep(-.006, -.018, p.y) * .7)                          # muzzle, chin
        for ex, ey, ez in EYES:                                                                                                      # shut eyes: a soft dark crescent
            dx = p.x - ex
            if abs(dx) < .0095 and p.z > .035 and abs(p.y - (ey - .0015 + 22 * dx * dx)) < .0011: c = mix(c, lid, .9)
        if (p - Vector(NOSE)).length < .0068 and n.z > .3: c = mix(c, pink, .9)
        return c
    paint(head, coatHead)
    for v in head.data.vertices: v.co *= HS
    for e in ears: e.matrix_world = Matrix.Scale(HS, 4) @ e.matrix_world
    bake_ao([body, tail]); bake_ao([head], ground=False, strength=.6)
    finish(body, 'cat_body', 16000); finish(tail, 'cat_tail', 5000); finish(head, 'cat_head', 12000)
    for side, e in zip((-1, 1), ears): finish(e, 'cat_ear_l' if side < 0 else 'cat_ear_r')
    bake_fur([(body, (0, 0, .6, .6)), (head, (.6, 0, .4, .4)), (tail, (.6, .4, .4, .4)), (ears[0], (0, .6, .2, .2)), (ears[1], (.2, .6, .2, .2))], 'cat')
    for name, at in [('cat_headpivot', PIVOT), ('cat_eye_l', EYES[0]), ('cat_eye_r', EYES[1]), ('cat_nose', NOSE)]:
        e = link(bpy.data.objects.new(name, None)); e.location = T(*at) * (1 if name == 'cat_headpivot' else HS); made.append(e)

# ------------------------------------------------------------------ the crane: a real crane's planes, not a doodle
def build_crane():
    """A classic crane: a hollow diamond body, two broad flat wings off its top ridge, a thin neck and tail rising from its belly."""
    bm = bmesh.new()
    def v(x, y, z): return bm.verts.new(T(x, y, z))
    def f(*vs): bm.faces.new(vs)
    F, K = v(.04, .036, 0), v(-.04, .036, 0)                         # the top ridge: wing roots run along it
    NF, NK = v(.02, .011, 0), v(-.02, .011, 0)                       # belly ridge: neck and tail come out of its ends
    for s in (1, -1):
        S = v(0, .024, .019 * s)                                     # the puffed side of the body
        f(F, S, NF); f(NF, S, NK); f(NK, S, K); f(F, K, S)
        W = v(-.008, .056, .088 * s)                                 # wing tip, a little raised
        C = v(.0, .041, .04 * s)                                     # the valley crease down the wing's middle
        f(F, C, W); f(C, K, W); f(F, K, C)
    for d, tip in ((1, (.088, .098, 0)), (-1, (-.092, .09, 0))):    # neck, tail: thin flattened pyramids
        P1, P2, t = v(d * .032, .03, 0), v(d * .021, .012, 0), v(*tip)
        for s in (1, -1):
            m = v(d * .027, .021, .004 * s); f(P1, m, t); f(m, P2, t)
        if d > 0:                                                    # the head: the neck's tip folded forward and down
            r = v(.081, .09, 0); h = v(.104, .084, 0)
            for s in (1, -1): f(r, v(.085, .094, .0022 * s), h)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    for e in bm.faces: e.normal_update()
    o = obj_from_bm(bm, 'crane_paper'); mod(o, 'SOLIDIFY', thickness=.0006, offset=0)
    paint(o, lambda p, n: (1, 1, 1)); bake_ao([o], strength=.5)
    for poly in o.data.polygons: poly.use_smooth = False
    o.name = o.data.name = 'crane_paper'; made.append(o)

# ------------------------------------------------------------------ the Miata: a red ND RF, built from its real dimensions (metres), shrunk on the page
def kf(pts, x):
    """piecewise-linear keyframes [(x, v)] sorted by descending x, smoothed."""
    for (x0, v0), (x1, v1) in zip(pts, pts[1:]):
        if x1 <= x <= x0:
            t = (x0 - x) / (x0 - x1); t = t * t * (3 - 2 * t); return v0 + (v1 - v0) * t
    return pts[0][1] if x > pts[0][0] else pts[-1][1]

def loft(name, xs, section, nseg=40):
    """section(x, s) -> (y, z) for s in [0,1) around the loop; capped ends."""
    bm = bmesh.new(); rings = []
    for x in xs: rings.append([bm.verts.new(T(x, *section(x, k / nseg))) for k in range(nseg)])
    for A, B in zip(rings, rings[1:]):
        for k in range(nseg): bm.faces.new((A[k], A[(k + 1) % nseg], B[(k + 1) % nseg], B[k]))
    bm.faces.new(rings[0][::-1]); bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return obj_from_bm(bm, name)

def build_miata():
    FA, RA, TRK, TR = 1.15, -1.16, .75, .31                   # axles, half-track, tyre radius
    ys_ = [(1.96, .46), (1.86, .58), (1.55, .71), (1.15, .785), (.75, .745), (.3, .73), (-.4, .74), (-1.16, .835), (-1.7, .82), (-1.91, .73), (-1.96, .60)]   # the shoulder / character line
    yc_ = [(1.96, .44), (1.82, .55), (1.4, .64), (1.0, .69), (.42, .755), (-.5, .78), (-1.62, .83), (-1.9, .78), (-1.96, .62)]                          # hood and deck centreline
    yb_ = [(1.96, .30), (1.86, .18), (1.5, .155), (-1.6, .165), (-1.9, .27), (-1.96, .40)]
    hw_ = [(1.96, .36), (1.88, .68), (1.7, .81), (1.15, .87), (.3, .84), (-1.16, .875), (-1.75, .83), (-1.92, .70), (-1.96, .52)]
    yt_ = ys_
    def body_sec(x, s):
        yb, ys, yc, hw = kf(yb_, x), kf(ys_, x), kf(yc_, x), kf(hw_, x)
        yc = min(yc, ys - .005)
        half = [(0, yb), (.86 * hw, yb + .012), (hw, yb + .5 * (ys - yb)), (.955 * hw, ys - .012), (.83 * hw, ys + .004), (.42 * hw, (ys + yc) / 2 - .004), (0, yc)]
        loop = half + [(-z, y) for z, y in half[-2:0:-1]]
        seg = [math.dist(loop[k], loop[(k + 1) % len(loop)]) for k in range(len(loop))]; L = sum(seg); d = s * L
        for k, l in enumerate(seg):
            if d <= l or k == len(seg) - 1:
                (z0, y0), (z1, y1) = loop[k], loop[(k + 1) % len(loop)]; t = min(1, d / l); return y0 + (y1 - y0) * t, z0 + (z1 - z0) * t
            d -= l
    xs = [1.96 - 3.92 * i / 150 for i in range(151)]
    body = loft('miata_body', xs, body_sec, 72)
    mod(body, 'SUBSURF', levels=1)
    for ax in (FA, RA):                                                             # wheel arches
        bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=TR + .045, depth=2.4, location=T(ax, TR + .02, 0), rotation=(0, 0, 0))
        cut = bpy.context.active_object; cut.rotation_euler = (math.pi / 2, 0, 0)
        m = body.modifiers.new('arch', 'BOOLEAN'); m.operation = 'DIFFERENCE'; m.solver = 'EXACT'; m.object = cut
        activate(body); bpy.ops.object.modifier_apply(modifier=m.name); bpy.data.objects.remove(cut)
    # the RF top: windscreen in a black frame, a short piano-black roof, side glass, and the flying buttresses with the upright rear window between them
    def mesh(name, verts, faces, thick=0):
        bm = bmesh.new(); vs = [bm.verts.new(T(*v)) for v in verts]
        for f in faces: bm.faces.new([vs[k] for k in f])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces); o = obj_from_bm(bm, name)
        if thick: mod(o, 'SOLIDIFY', thickness=thick, offset=0)
        return o
    WB, WT, RR = (.41, .79), (-.10, 1.195), (-.50, 1.215)           # windscreen base, windscreen top, roof rear (x, y)
    ws = mesh('rf_ws', [(WB[0], WB[1], -.71), (WB[0], WB[1], .71), (WT[0], WT[1], .58), (WT[0], WT[1], -.58)], [(0, 1, 2, 3)], .012)
    roofv, rooff = [], []
    for i_ in range(7):
        x = WT[0] + (RR[0] - WT[0]) * i_ / 6
        for k in range(9):
            z = -.6 + 1.2 * k / 8; roofv.append((x, WT[1] + (RR[1] - WT[1]) * i_ / 6 + .022 * (1 - (z / .6) ** 2) - .012 * (z / .6) ** 4, z * (1 - .03 * i_ / 6)))
    for i_ in range(6):
        for k in range(8): rooff.append((i_ * 9 + k, i_ * 9 + k + 1, (i_ + 1) * 9 + k + 1, (i_ + 1) * 9 + k))
    roof = mesh('rf_roof', roofv, rooff, .025)
    sides = []
    for sz in (-1, 1):
        sides.append(mesh('rf_side', [(.38, .855, sz * .735), (WT[0] + .02, 1.17, sz * .595), (RR[0] + .01, 1.19, sz * .6), (RR[0] - .02, .855, sz * .745)], [(0, 1, 2, 3)], .01))
        # a buttress: a solid wedge from the roof's rear corner down to the deck, its outer face flush with the body side
        P = [(RR[0], RR[1] + .005, .63), (-1.56, .9, .735), (RR[0] - .03, .84, .755), (RR[0], RR[1] + .005, .43), (-1.56, .9, .52), (RR[0] - .03, .84, .5)]
        sides.append(mesh('rf_fin', [(x, y, sz * z) for x, y, z in P], [(0, 1, 2), (3, 5, 4), (0, 3, 4, 1), (0, 2, 5, 3), (1, 4, 5, 2)]))
    rw = mesh('rf_rear', [(RR[0] - .02, .86, -.45), (RR[0] - .02, .86, .45), (RR[0] - .07, 1.17, .45), (RR[0] - .07, 1.17, -.45)], [(0, 1, 2, 3)], .01)
    for o in sides: mod(o, 'BEVEL', width=.006, segments=2, limit_method='ANGLE', angle_limit=.6)
    bpy.ops.object.select_all(action='DESELECT')
    for o in [ws, roof, rw] + sides: o.select_set(True)
    bpy.context.view_layer.objects.active = roof; bpy.ops.object.join(); cab = bpy.context.active_object; cab.name = cab.data.name = 'miata_cabin'

    red, black, glass, chrome, tail, grey = srgb('#a0101a'), srgb('#0b0b0d'), srgb('#34475c'), srgb('#d8dde3'), srgb('#ff2d2d'), srgb('#2b2c30')
    def coat_body(p, n):
        x, y, z = p.x, p.y, p.z; ys = kf(ys_, x); hw = kf(hw_, x)
        if x > 1.74 and abs(z) < .5 - (y - .2) * .5 and .2 < y < .43 and n.x > .25: return black       # the wide grin
        if x < -1.82 and abs(z) > .36 and .58 < y < .74 and n.x < -.2: return tail                     # round tails
        if x < -1.84 and y < .4: return grey                                                          # rear diffuser
        if y < .22: return black
        return red
    paint(body, coat_body)
    # ND headlamps: slim smoked units fitted to the body, pointed by the grille corners and sweeping up and back along the fenders,
    # an LED line along their upper edge and a round projector lens toward the outer end
    NU, NV = 64, 18
    bm = bmesh.new(); lamp_uv = {}
    for sz in (-1, 1):
        rows = []
        for i in range(NU + 1):
            t = i / NU
            cx, cz = 1.885 - .41 * t + .03 * math.sin(math.pi * t), .40 + .38 * t
            tx, tz = -.41 + .03 * math.pi * math.cos(math.pi * t), .38; L = math.hypot(tx, tz); nx, nz = -tz / L, tx / L   # back and inward
            if nx > 0: nx, nz = -nx, -nz
            h = .006 + .052 * sstep(0, .55, t) * (1 - .45 * sstep(.86, 1, t))
            row = []
            for j in range(NV + 1):
                v = j / NV; off = (v - .45) * 2 * h
                x, z = cx + nx * off, cz + nz * off
                hit, loc, nrm, _ = body.ray_cast(T(x, 3, z * sz), Vector((0, 0, -1)))
                if not hit: row.append(None); continue
                vert = bm.verts.new(loc + nrm * .006); lamp_uv[vert] = (t, v); row.append(vert)
            rows.append(row)
        for A, B in zip(rows, rows[1:]):
            for j in range(NV):
                q = (A[j], A[j + 1], B[j + 1], B[j]) if sz > 0 else (B[j], B[j + 1], A[j + 1], A[j])
                if all(q): bm.faces.new(q)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        if F(f.normal)[1] < 0: f.normal_flip()
    bm.verts.index_update(); uvs = [lamp_uv[v] for v in bm.verts]
    lamps = obj_from_bm(bm, 'miata_lamps')
    smoke, led, lens, rim, refl = srgb('#121418'), srgb('#eef4ff'), srgb('#1c2026'), srgb('#b8c0ca'), srgb('#4a525c')
    me = lamps.data; attr = me.color_attributes.new('col', 'FLOAT_COLOR', 'POINT'); me.color_attributes.active_color = attr
    for k, (t, v) in enumerate(uvs):
        d = math.hypot((t - .7) * .57, (v - .42) * 2 * .052)                          # metres from the lens centre
        c = smoke
        if v > .1 and v < .9 and t > .08: c = mix(smoke, refl, .35)                     # the chrome reflector bowl behind the smoked glass
        if d < .034: c = rim
        if d < .022: c = lens
        if .7 < v < .84 and t > .14: c = led
        if v < .08 or v > .94 or t > .985: c = smoke                                       # a dark bezel all round
        attr.data[k].color = (*c, 1)
    def coat_cab(p, n):
        x, y, z = p.x, p.y, p.z
        if x > -.12 and y < 1.19:                                                        # windscreen: glass inside a black frame
            t = (WB[0] - x) / (WB[0] - WT[0]); edge = min(t, 1 - t) * .5; w = .71 - .13 * t
            return glass if (edge > .03 and abs(z) < w - .05) else black
        if -.5 < x < .4 and abs(z) > .57 and y < 1.18: return glass if (y > .88 and y < 1.15) else black   # side glass
        if x < -.49 and abs(z) < .46 and y < 1.18 and n.x < -.2: return glass               # the upright rear window
        return black                                                                         # piano-black roof and buttresses (Club)
    paint(cab, coat_cab)
    parts = [body, cab, lamps]
    for ax in (FA, RA):
        for sz in (-1, 1):
            t = cyl('miata_tyre', TR, .205, (ax, TR, sz * TRK), axis='z', seg=48, bevel=.05, bseg=3)
            paint(t, lambda p, n: srgb('#121212'))
            bm = bmesh.new(); R = [.0, .03, .06, .09, .12, .15, .18, .2, .215]; S = 80
            rings = [[bm.verts.new(T(ax + r * math.cos(k / S * 6.2832), TR + r * math.sin(k / S * 6.2832), sz * (TRK + .112 - .028 * (r / .215) ** 2))) for k in range(S)] for r in R]
            for A, B in zip(rings, rings[1:]):
                for k in range(S): bm.faces.new((A[k], A[(k + 1) % S], B[(k + 1) % S], B[k]) if sz > 0 else (B[k], B[(k + 1) % S], A[(k + 1) % S], A[k]))
            bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6); r = obj_from_bm(bm, 'miata_rim')
            def coat_rim(p, n, ax=ax):
                d = math.hypot(p.x - ax, p.y - TR); a = math.atan2(p.y - TR, p.x - ax)
                return srgb('#8d9096') if (d < .055 or d > .195 or math.cos(5 * a) > .45) else srgb('#0d0d0f')
            paint(r, coat_rim); parts += [t, r]
    bake_ao(parts, strength=.6)
    import bmesh as _b
    tyres = [o for o in parts if o.name.startswith('miata_tyre')]; rims = [o for o in parts if o.name.startswith('miata_rim')]
    for group, name in ((tyres, 'miata_tyres'), (rims, 'miata_rims')):
        bpy.ops.object.select_all(action='DESELECT')
        for o in group: o.select_set(True)
        bpy.context.view_layer.objects.active = group[0]; bpy.ops.object.join(); j = bpy.context.active_object; finish(j, name)
    finish(body, 'miata_body', 30000); finish(cab, 'miata_cabin'); finish(lamps, 'miata_lamps')
    for poly in cab.data.polygons: poly.use_smooth = False

# ------------------------------------------------------------------ hard props
def obj_from_bm(bm, name):
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free(); return link(bpy.data.objects.new(name, me))

def box(name, size, at, bevel=0, seg=4):
    bpy.ops.mesh.primitive_cube_add(size=1, location=T(*at)); o = bpy.context.active_object; o.name = name
    o.scale = (size[0], size[2], size[1]); bpy.ops.object.transform_apply(scale=True)
    if bevel: mod(o, 'BEVEL', width=bevel, segments=seg, limit_method='NONE')
    return o

def cyl(name, r, h, at, axis='y', seg=48, bevel=0, bseg=3):
    bpy.ops.mesh.primitive_cylinder_add(vertices=seg, radius=r, depth=h, location=(0, 0, 0)); o = bpy.context.active_object; o.name = name
    if axis == 'z': o.rotation_euler = (math.pi / 2, 0, 0)        # three z = blender -y
    elif axis == 'x': o.rotation_euler = (0, math.pi / 2, 0)
    bpy.ops.object.transform_apply(rotation=True); o.location = T(*at); bpy.ops.object.transform_apply(location=True)
    if bevel: mod(o, 'BEVEL', width=bevel, segments=bseg, limit_method='ANGLE', angle_limit=.7)
    return o

def lathe(name, prof, seg=64, closed=False):
    """prof: [(radius, height)] in three units, spun around +y."""
    bm = bmesh.new(); rings = []
    for k in range(seg):
        a = k / seg * math.pi * 2; rings.append([bm.verts.new(T(r * math.cos(a), h, r * math.sin(a))) for r, h in prof])
    for k in range(seg):
        A, B = rings[k], rings[(k + 1) % seg]
        for i in range(len(prof) - 1): bm.faces.new((A[i], A[i + 1], B[i + 1], B[i]))
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6); bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return obj_from_bm(bm, name)

def band(name, r, y0, y1, a0, a1, seg=48):
    """a curved label strip with uv 0..1 across the arc and up the height."""
    bm = bmesh.new(); uvl = bm.loops.layers.uv.new(); cols = []
    for k in range(seg + 1):
        a = a0 + (a1 - a0) * k / seg; cols.append((bm.verts.new(T(r * math.sin(a), y0, r * math.cos(a))), bm.verts.new(T(r * math.sin(a), y1, r * math.cos(a))), k / seg))
    for k in range(seg):
        (a, b, u0), (c, d, u1) = cols[k], cols[k + 1]
        f = bm.faces.new((a, c, d, b))
        for l, uvv in zip(f.loops, ((u0, 0), (u1, 0), (u1, 1), (u0, 1))): l[uvl].uv = uvv
    return obj_from_bm(bm, name)

def quad(name, w, h, at, facing='z'):
    """a flat rectangle with uv 0..1, facing +z (upright) or +y (lying flat)."""
    bm = bmesh.new(); uvl = bm.loops.layers.uv.new(); x, y, z = at
    if facing == 'z': pts = [T(x - w/2, y - h/2, z), T(x + w/2, y - h/2, z), T(x + w/2, y + h/2, z), T(x - w/2, y + h/2, z)]
    else: pts = [T(x - w/2, y, z + h/2), T(x + w/2, y, z + h/2), T(x + w/2, y, z - h/2), T(x - w/2, y, z - h/2)]
    f = bm.faces.new([bm.verts.new(p) for p in pts])
    for l, uvv in zip(f.loops, ((0, 0), (1, 0), (1, 1), (0, 1))): l[uvl].uv = uvv
    return obj_from_bm(bm, name)

def bake_group(objs, white=True, strength=.8):
    for o in objs:
        if white: paint(o, lambda p, n: (1, 1, 1))
    bake_ao(objs, strength=strength)
    for o in objs: o.hide_render = True

def union(a, b):
    activate(a); m = a.modifiers.new('u', 'BOOLEAN'); m.operation = 'UNION'; m.object = b; m.solver = 'EXACT'
    bpy.ops.object.modifier_apply(modifier='u'); bpy.data.objects.remove(b)

def cut(a, cutters):
    for c in cutters:
        activate(a); m = a.modifiers.new('d', 'BOOLEAN'); m.operation = 'DIFFERENCE'; m.object = c; m.solver = 'EXACT'
        bpy.ops.object.modifier_apply(modifier='d'); bpy.data.objects.remove(c)

def build_radio():
    W, H, D = .16, .095, .07
    body = box('radio_body', (W, H, D), (0, H / 2 + .004, 0), bevel=.011, seg=6)
    # recess for the grille and the display window
    cut(body, [cyl('c', .031, .02, (-.04, .0515, D / 2), axis='z', seg=64), box('c', (.074, .022, .02), (.035, .066, D / 2))])
    grille = cyl('radio_grille', .0305, .004, (-.04, .0515, D / 2 - .006), axis='z', seg=64)
    holes = []
    for i in range(-5, 6):
        for j in range(-5, 6):
            x, y = i * .0052 + (j % 2) * .0026, j * .0046
            if x * x + y * y < .026 ** 2: holes.append(cyl('h', .0016, .01, (-.04 + x, .0515 + y, D / 2 - .006), axis='z', seg=10))
    cut(grille, holes)
    display = quad('radio_display', .07, .018, (.035, .066, D / 2 - .007))
    knob = cyl('radio_knob', .0095, .012, (.035, .03, D / 2 + .002), axis='z', seg=48, bevel=.0012)
    cut(knob, [box('g', (.0016, .02, .006), (.035 + .0098 * math.cos(a), .03 + .0098 * math.sin(a), D / 2 + .003)) for a in [k / 28 * math.pi * 2 for k in range(28)]])
    dial = cyl('radio_knob2', .006, .008, (.062, .03, D / 2 + .001), axis='z', seg=36, bevel=.001)
    ant = [cyl('radio_ant', .0022 - k * .0005, .06, (.062, .095 + .03 + k * .055, -.02), seg=16) for k in range(3)]
    for a in ant[1:]: union(ant[0], a)
    bpy.ops.mesh.primitive_uv_sphere_add(radius=.003, location=T(.062, .095 + .03 + 2 * .055 + .031, -.02)); tip = bpy.context.active_object; union(ant[0], tip)
    base = cyl('radio_hinge', .005, .012, (.062, .1, -.02), axis='x', seg=24); union(ant[0], base)
    ant[0].name = 'radio_antenna'
    for o in (ant[0],):
        o.rotation_euler = (0, 0, 0)
    ant[0].matrix_world = Matrix.Translation(T(.062, .1, -.02)) @ Matrix.Rotation(.35, 4, T(0, 0, 1)) @ Matrix.Translation(-T(.062, .1, -.02))
    activate(ant[0]); bpy.ops.object.transform_apply(location=True, rotation=True)
    feet = [cyl('radio_foot', .006, .004, (sx * .062, .002, sz * .024), seg=20) for sx in (-1, 1) for sz in (-1, 1)]
    for f in feet[1:]: union(feet[0], f)
    feet[0].name = 'radio_feet'
    parts = [body, grille, knob, dial, ant[0], feet[0]]
    bake_group(parts)
    for o in parts + [display]: uv(o) if o is not display else None; finish(o, o.name)

def build_remote():
    bpy.ops.mesh.primitive_uv_sphere_add(segments=64, ring_count=32, radius=1, location=(0, 0, 0)); b = bpy.context.active_object
    for v in b.data.vertices:            # an elongated pebble: fuller at the front where the wheel sits, flat underneath
        x, y, z = F(v.co); k = .5 + .5 * x
        nx, ny, nz = x * .058, y * (.016 + .004 * k), z * (.019 + .003 * k)
        if ny < -.006: ny = -.006 - (ny + .006) * .25
        v.co = T(nx, ny + .016, nz)
    b.name = 'remote_body'
    wheel = cyl('remote_wheel', .0105, .009, (.026, .031, 0), axis='z', seg=48, bevel=.0012)
    cut(wheel, [box('g', (.0015, .004, .012), (.026 + .0107 * math.cos(a), .031 + .0107 * math.sin(a), 0)) for a in [k / 32 * math.pi * 2 for k in range(32)]])
    cut(b, [box('slot', (.026, .02, .012), (.026, .034, 0), bevel=.003)])
    led = cyl('remote_led', .0022, .002, (-.03, .0315, .006), seg=20)
    trig = box('remote_trigger', (.016, .008, .012), (.018, .006, 0), bevel=.003)
    parts = [b, wheel, trig]
    bake_group(parts)
    for o in parts + [led]: finish(o, o.name)

def build_glass():
    prof = [(0, 0), (.033, 0), (.0345, .002), (.0362, .03), (.0375, .088), (.0368, .0895), (.0348, .0885), (.0335, .03), (.0322, .016), (.028, .0135), (0, .0135)]
    g = lathe('glass_glass', prof, 96)
    liq = lathe('glass_liquid', [(0, .0137), (.0285, .0137), (.0323, .016), (.0332, .03), (.0333, .0372), (0, .0372)], 96)
    ices = []
    for k, (x, z, ry) in enumerate([(-.008, .004, .5), (.01, -.006, 1.2)]):
        ice = box('glass_ice%d' % k, (.026, .024, .026), (x, .036 + k * .006, z), bevel=.004, seg=3)
        mod(ice, 'SUBSURF', levels=1)
        tex = bpy.data.textures.new('n%d' % k, 'CLOUDS'); tex.noise_scale = .01
        activate(ice); m = ice.modifiers.new('d', 'DISPLACE'); m.texture = tex; m.strength = .0012; bpy.ops.object.modifier_apply(modifier='d')
        ice.rotation_euler = (.25, .3, ry); bpy.ops.object.transform_apply(rotation=True); ices.append(ice)
    for o in [g, liq] + ices: finish(o, o.name)

def build_bottle():
    # Nikka's Yoichi flask: a rounded-rectangle body, flat front for the label, sloped shoulders into a round neck
    prof = [(0, 0), (.04, 0), (.0438, .004), (.0448, .012), (.0452, .2), (.0436, .212), (.034, .226), (.021, .238), (.0165, .248), (.0158, .282), (.0168, .285), (.0168, .29), (.0152, .292), (0, .292)]
    def flask(o, wide=1.1, deep=.74, n=5.0, y0=.2, y1=.238):
        for v in o.data.vertices:
            x, y, z = F(v.co); r = math.hypot(x, z)
            if r < 1e-6: continue
            c, s_ = x / r, z / r
            sx = r * wide * math.copysign(abs(c) ** (2 / n), c); sz = r * deep * math.copysign(abs(s_) ** (2 / n), s_)
            k = sstep(y0, y1, y)
            v.co = T(sx + (x - sx) * k, y, sz + (z - sz) * k)
    glass = lathe('bottle_glass', prof, 96); flask(glass); mod(glass, 'SUBSURF', levels=1)
    liq = lathe('bottle_liquid', [(0, .006), (.042, .006), (.0432, .012), (.0436, .19), (0, .19)], 64); flask(liq)
    cap = cyl('bottle_cap', .0178, .038, (0, .298, 0), seg=64, bevel=.002)
    label = band('bottle_label', .0456, .05, .178, -math.pi * .3, math.pi * .3); flask(label)
    neck = band('bottle_necklabel', .0171, .25, .284, -math.pi, math.pi, 64)
    bake_group([cap]); uv(cap)
    for o in (glass, liq, cap, label, neck): finish(o, o.name)

def build_plant():
    pot = lathe('plant_pot', [(0, .0), (.11, 0), (.125, .005), (.15, .05), (.158, .33), (.165, .34), (.165, .352), (.152, .355), (.145, .345), (.138, .3), (0, .3)], 96)
    mod(pot, 'SUBSURF', levels=1)
    soil = cyl('plant_soil', .14, .01, (0, .325, 0), seg=64)
    bm = bmesh.new()
    leaves = []
    for i in range(15):
        a = i / 15 * math.pi * 2 + random.uniform(-.25, .25); r0 = random.uniform(.01, .07)
        H = random.uniform(.45, .9); lean = random.uniform(.08, .22); twist = random.uniform(-.8, .8); W = random.uniform(.03, .045)
        rows = []
        for k in range(15):
            t = k / 14; w = W * math.sin(min(1, t * 1.15 + .12) * math.pi * .5) * (1 - t ** 3 * .95) + .002
            cx = math.cos(a) * (r0 + lean * t * t * H); cz = math.sin(a) * (r0 + lean * t * t * H); y = .33 + t * H
            ang = a + math.pi / 2 + twist * t; dx, dz = math.cos(ang) * w, math.sin(ang) * w
            fold = .25 * w                                                                   # a shallow V down the middle
            rows.append([bm.verts.new(T(cx - dx, y, cz - dz)), bm.verts.new(T(cx + math.cos(a) * fold * .0 - 0, y - fold * .3, cz)), bm.verts.new(T(cx + dx, y, cz + dz))])
        for k in range(14):
            for j in range(2): bm.faces.new((rows[k][j], rows[k][j + 1], rows[k + 1][j + 1], rows[k + 1][j]))
    leavesO = obj_from_bm(bm, 'plant_leaves'); mod(leavesO, 'SOLIDIFY', thickness=.0025, offset=0); mod(leavesO, 'SUBSURF', levels=1)
    dark, light, edge = srgb('#2b4a2a'), srgb('#4f7a3e'), srgb('#c8bd62')
    def leafCol(p, n):
        band_ = .5 + .5 * math.sin(p.y * 160 + math.sin(p.x * 90) * 2)
        return mix(dark, light, band_ * .7)
    paint(leavesO, leafCol)
    # yellow margins: vertices far from each leaf's midline get the edge colour (approximate by local curvature of colour)
    paint(pot, lambda p, n: (1, 1, 1)); paint(soil, lambda p, n: (1, 1, 1))
    bake_ao([pot, soil, leavesO], strength=.7)
    for o in (pot, soil, leavesO): o.hide_render = True; finish(o, o.name)

def build_seiko():
    case = box('seiko_case', (.026, .007, .032), (0, .0055, 0), bevel=.0022, seg=5)
    cut(case, [box('w', (.021, .006, .027), (0, .0095, 0), bevel=.0008, seg=2)])
    for sz in (-1, 1):
        for sx in (-1, 1): union(case, box('lug', (.004, .004, .008), (sx * .0085, .0045, sz * .019), bevel=.0012, seg=3))
    crown = cyl('seiko_crown', .0022, .003, (.0145, .0055, 0), axis='x', seg=24, bevel=.0004); union(case, crown)
    dial = quad('seiko_dial', .021, .027, (0, .0075, 0), facing='y')
    crystal = box('seiko_crystal', (.0212, .0018, .0272), (0, .0086, 0), bevel=.0008, seg=3)
    straps = []
    for sz in (-1, 1):
        st = box('st', (.018, .0028, .07), (0, .0016, sz * .056), bevel=.0012, seg=3)
        for v in st.data.vertices:           # lies on the desk, curling up into the lugs
            p = Vector(F(v.co)); k = max(0, 1 - (abs(p.z) - .021) / .012)
            v.co = T(p.x, p.y + .003 * k, p.z)
        straps.append(st)
    union(straps[0], straps[1]); straps[0].name = 'seiko_strap'
    bake_group([case, straps[0]]); uv(straps[0])
    for o in (case, dial, crystal, straps[0]): finish(o, o.name)


def build_heart():
    # Noguchi's 1000 Horsepower Heart (c. 1938, plaster, paint; lost), inferred from the one archive photograph:
    # an engine block grown into a heart. Finned cylinder, a pipe across the top, a ribbed stack behind, an aorta-like
    # arch on the left, a cut boss with a bore, a two-lobed ventricle low right, stepped blocks low left, on a cone stem.
    S = .11; parts = []
    def place(o, at, d=(0, 1, 0)):
        dB = T(*d).normalized(); o.rotation_mode = 'QUATERNION'; o.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(dB)
        o.location = T(*[a * S for a in at]); activate(o); bpy.ops.object.transform_apply(location=True, rotation=True, scale=True); parts.append(o); return o
    def tube(r, h, at, d, bevel=.01, seg=48):
        bpy.ops.mesh.primitive_cylinder_add(vertices=seg, radius=r * S, depth=h * S); o = bpy.context.active_object
        if bevel: mod(o, 'BEVEL', width=bevel * S, segments=3, limit_method='ANGLE', angle_limit=.7)
        return place(o, at, d)
    def ring(R, r, at, d):
        bpy.ops.mesh.primitive_torus_add(major_radius=R * S, minor_radius=r * S, major_segments=48, minor_segments=16); return place(bpy.context.active_object, at, d)
    body = metaball('heart_body', [(T(*[a * S for a in p]), r * S) for p, r in [
        ((0, .5, -.02), .4), ((-.04, .68, -.06), .3), ((.1, .36, .0), .32), ((-.1, .3, -.02), .28), ((.02, .16, -.02), .26), ((.12, .6, -.12), .26)]], res=.0006)
    parts.append(body)
    lobe = metaball('heart_lobe', [(T(*[a * S for a in p]), r * S) for p, r in [((.2, .36, .14), .3), ((.24, .12, .12), .3), ((.14, .24, .18), .2), ((.08, .04, .06), .18)]], res=.0006)
    parts.append(lobe)
    for m in (body, lobe): mod(m, 'SMOOTH', factor=.9, iterations=8); mod(m, 'SUBSURF', levels=1)
    ax = (-.25, 1, .12)
    tube(.13, .34, (-.02, .7, .06), ax)                                       # the cylinder
    n = Vector(ax).normalized()
    for k in range(7): tube(.2, .02, tuple(Vector((-.02, .7, .06)) + n * (-.11 + k * .036)), ax, bevel=.008)   # its cooling fins
    tube(.085, .38, (-.05, .94, .07), (1, .12, .3))                          # the pipe across the top
    tube(.075, .07, (.0, 1.0, -.04), (.25, .2, 1))                           # the cap behind it
    for k in range(4): ring(.1, .04, (.14 + k * .008, .7 + k * .068, -.14), (.12, 1, -.1))   # the ribbed stack behind
    cu = bpy.data.curves.new('arch', 'CURVE'); cu.dimensions = '3D'; cu.bevel_depth = .034 * S; cu.bevel_resolution = 4
    sp = cu.splines.new('BEZIER'); pts = [(-.2, .5, .04), (-.29, .74, .04), (-.18, .92, .0), (-.06, .97, -.02)]
    sp.bezier_points.add(len(pts) - 1)
    for b, q in zip(sp.bezier_points, pts): b.co = T(*[a * S for a in q]); b.handle_left_type = b.handle_right_type = 'AUTO'
    ao = link(bpy.data.objects.new('arch', cu)); activate(ao); bpy.ops.object.convert(target='MESH'); parts.append(bpy.context.view_layer.objects.active)
    boss = tube(.18, .28, (-.2, .46, .1), (-1, .05, .5), bevel=.014)       # the cut boss, with its bore
    bpy.ops.mesh.primitive_cylinder_add(vertices=24, radius=.022 * S, depth=.2 * S); bore = place(bpy.context.active_object, (-.17, .5, .2), (0, .3, 1))
    parts.remove(bore); cut(boss, [bore])
    for size, at, ry in [((.2, .12, .18), (-.1, .2, .05), .4), ((.14, .09, .13), (-.15, .12, .1), .9), ((.1, .07, .1), (-.06, .06, .08), .2)]:
        b = box('blk', tuple(a * S for a in size), (0, 0, 0), bevel=.008 * S, seg=2)
        b.rotation_euler = (0, 0, ry); activate(b); bpy.ops.object.transform_apply(rotation=True); place(b, at)
    stem = lathe('stem', [(0, -.2 * S), (.15 * S, -.2 * S), (.15 * S, -.18 * S), (.11 * S, -.17 * S), (.035 * S, .06 * S), (0, .06 * S)], seg=48)
    parts.append(stem)
    for o in parts: o.data.materials.clear()
    activate(parts[0])
    for o in parts: o.select_set(True)
    bpy.ops.object.join(); h = bpy.context.view_layer.objects.active
    zmin = min(v.co.z for v in h.data.vertices)
    for v in h.data.vertices: v.co.z -= zmin
    paint(h, lambda p, n: (1, 1, 1)); bake_ao([h], strength=.8)
    finish(h, 'heart_body', faces=40000)

YAW, ROLL, BEND = float(os.environ.get('BYAW', -8.8)), float(os.environ.get('BROLL', 4)), float(os.environ.get('BBEND', 9))
def straighten(me, yaw=YAW, roll=ROLL, bend=BEND):
    # the scan was taken mid-turn: face and shoulders yawed ~9°, shoulders off level, head leaning off the neck. A sculptor sets it square.
    zs = [v.co.z for v in me.vertices]; z0 = min(zs); H = max(zs) - z0
    cx = sum(v.co.x for v in me.vertices) / len(me.vertices); cy = sum(v.co.y for v in me.vertices) / len(me.vertices)
    Rz = Matrix.Rotation(math.radians(yaw), 3, 'Z'); Ry = Matrix.Rotation(math.radians(roll), 3, 'Y')
    piv = None
    for v in me.vertices: v.co = Ry @ (Rz @ (v.co - Vector((cx, cy, z0))))
    neck = [v.co for v in me.vertices if abs(v.co.z - .5 * H) < .02 * H]; piv = sum(neck, Vector()) / len(neck)
    for v in me.vertices:
        t = min(1, max(0, (v.co.z - .44 * H) / (.18 * H))); w = t * t * (3 - 2 * t)
        if w: v.co = piv + Matrix.Rotation(math.radians(bend * w), 3, 'Y') @ (v.co - piv)
    me.update()

def build_bust():
    # a 2014 3D scan of Davy, carved in marble: centred, the ragged scan edge cut flat, remeshed watertight, on a black plinth
    scan = os.environ.get('BUST_OBJ')                          # the scan stays on my machine; point at it when building
    if not scan or not os.path.exists(scan): sys.exit('build_bust: set BUST_OBJ to the head scan .obj (or leave bust out with --only)')
    bpy.ops.wm.obj_import(filepath=scan)
    o = bpy.context.selected_objects[0]; activate(o); bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    o.data.materials.clear()
    straighten(o.data)
    bb = [v.co for v in o.data.vertices]
    lo = Vector((min(v.x for v in bb), min(v.y for v in bb), min(v.z for v in bb))); hi = Vector((max(v.x for v in bb), max(v.y for v in bb), max(v.z for v in bb)))
    k = .15 / (hi.z - lo.z)
    for v in o.data.vertices: v.co = Vector(((v.co.x - (lo.x + hi.x) / 2) * k, (v.co.y - (lo.y + hi.y) / 2) * k, (v.co.z - lo.z) * k))
    bm = bmesh.new(); bm.from_mesh(o.data)
    cut = bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, .01), plane_no=(0, 0, 1), clear_inner=True)
    edges = [e for e in cut['geom_cut'] if isinstance(e, bmesh.types.BMEdge)]
    bmesh.ops.holes_fill(bm, edges=bm.edges[:], sides=0)
    bm.to_mesh(o.data); bm.free()
    for v in o.data.vertices: v.co.z -= .01
    mod(o, 'REMESH', mode='VOXEL', voxel_size=.0011)
    mod(o, 'SMOOTH', factor=.5, iterations=2)
    o.location = (0, 0, .052); activate(o); bpy.ops.object.transform_apply(location=True)
    plinth = box('bust_plinth', (.1, .05, .085), (0, .025, 0), bevel=.003, seg=3)
    plate = box('bust_plate', (.05, .012, .002), (0, .025, .0435), bevel=.0006, seg=2)
    paint(o, lambda p, n: (1, 1, 1)); paint(plinth, lambda p, n: (1, 1, 1))
    bake_ao([o, plinth], strength=.75)
    bpy.data.objects.remove(plate)
    finish(o, 'bust_head', faces=24000); finish(plinth, 'bust_plinth')

BUILD = {'cat':build_cat2, 'crane':build_crane, 'radio':build_radio, 'glass':build_glass, 'bottle':build_bottle, 'plant':build_plant, 'seiko':build_seiko, 'miata':build_miata, 'bust':build_bust, 'heart':build_heart}
for k, fn in BUILD.items():
    if ONLY is None or k in ONLY: fn()

# ------------------------------------------------------------------ export / preview
if PREVIEW:
    scene.render.engine = 'CYCLES'; scene.cycles.samples = 32; scene.render.resolution_x = 900; scene.render.resolution_y = 600
    mat = bpy.data.materials.new('vc'); mat.use_nodes = True; nt = mat.node_tree; bsdf = nt.nodes['Principled BSDF']
    a = nt.nodes.new('ShaderNodeVertexColor'); a.layer_name = 'col'; nt.links.new(a.outputs['Color'], bsdf.inputs['Base Color']); bsdf.inputs['Roughness'].default_value = .8
    for o in made:
        if o.data: o.data.materials.clear(); o.data.materials.append(mat)
    bpy.ops.mesh.primitive_plane_add(size=2); g = bpy.context.active_object
    gm = bpy.data.materials.new('g'); gm.use_nodes = True; gm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (.12, .06, .03, 1); g.data.materials.append(gm)
    head = bpy.data.objects.get('cat_head'); pv = bpy.data.objects.get('cat_headpivot')
    if head and pv:
        head.location = pv.location
        for e in ('cat_ear_l', 'cat_ear_r'): bpy.data.objects[e].location += pv.location
        head = None
    if head:   # same pose as the page: at the end of the curl, rolled down into the paws
        import mathutils
        C = Matrix(((1, 0, 0), (0, 0, -1), (0, 1, 0)))
        R3 = mathutils.Euler((.95, -.5, .25), 'XYZ').to_matrix()
        th = 1.38 * math.pi; R = .044; end = Vector((math.cos(th) * R, 0, math.sin(th) * R)); th2 = .98 * th; prev = Vector((math.cos(th2) * (.052 - .008 * .98), 0, math.sin(th2) * (.052 - .008 * .98)))
        tng = (end - prev).normalized(); pos = end + tng * .026; pos.y = .04
        head.matrix_world = Matrix.Translation(T(pos.x, pos.y, pos.z)) @ (C @ R3 @ C.inverted()).to_4x4()
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); link(cam); scene.camera = cam
    cam.location = T(.3, .5, .62); cam.rotation_euler = (T(0, .06, 0) - cam.location).to_track_quat('-Z', 'Y').to_euler(); cam.data.lens = 55
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN')); link(sun); sun.data.energy = 3; sun.rotation_euler = (.7, .2, .6)
    w = bpy.data.worlds.new('w'); scene.world = w; w.use_nodes = True; w.node_tree.nodes['Background'].inputs['Strength'].default_value = .6
    scene.render.filepath = PREVIEW; bpy.ops.render.render(write_still=True)
else:
    bpy.ops.object.select_all(action='DESELECT')
    for o in made:
        o.select_set(True)
        if o.data: o.data.materials.clear()
    bpy.ops.export_scene.gltf(filepath=OUT, use_selection=True, export_yup=True, export_apply=True, export_materials='NONE',
        export_vertex_color='ACTIVE', export_active_vertex_color_when_no_material=True, export_draco_mesh_compression_enable=True)
    print('exported', OUT, os.path.getsize(OUT))
