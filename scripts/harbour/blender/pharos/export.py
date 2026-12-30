"""The Pharos of Alexandria - build + export public/harbour/lighthouse.glb (meshopt) and its .gz twin.

    blender -b --factory-startup -P scripts/harbour/blender/pharos/export.py [-- --v1 | --v2 | --v3] [--out <path>] [--no-compress] [--no-ao]

Default (or --v3): the shipped PharosVille 2.0 woodblock three-stage Pharos (pharos_v3.py: fortress bastion, square /
octagon / tholos with dark-slate setback eaves over Bengara bracket galleries, sun-wheel finial), contract-checked like
v1/v2 plus the braziers, the 22,000-triangle budget and the One Scarlet palette check (woodblock-palette.ts
isAlarmScarlet()). A bare run therefore rebuilds the tower public/harbour/lighthouse.glb ships, never an older one.
--v2 builds the v2 tower (pharos_v2.py, E18 Pharos proportions + E15 baked AO); --v1 rebuilds the v1 tower
(pharos_geo.py) byte for byte.
--out <path> writes the meshopt GLB (+ .gz) to <path> (raw scratch + report beside it) and leaves
public/harbour/lighthouse.glb untouched.
Raw GLB -> outputs/harbour/pharos/lighthouse.raw.glb (scratch, also used by render.py --glb)
Runtime -> public/harbour/lighthouse.glb (EXT_meshopt_compression) + lighthouse.glb.gz (gzip -9 -n). The committed .gz is
           zopfli: export with --no-compress, then `npm run harbour:compress` writes the missing sibling.
The GLB is authored at the platform centre, unrotated; the runtime stands it at layout.pharos (or the
'pharos' landmark) and turns it by that rotationY / headingRad. Nodes: see pharos_geo.py.
Every export asserts the anchors the runtime reads (contract() below) before it writes anything public. The meshopt GLB
and its .gz are made and checked beside the raw one, then renamed into place; a failed compression publishes nothing.
"""
import sys, os, json, subprocess, gzip, shutil, struct
sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..', '..', '..'))
sys.path.insert(0, os.path.join(HERE, '..', 'hulls'))
sys.path.insert(0, HERE)
import bpy
import hb_lib
from hb_lib import reset_scene, descendants

ARGV = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
assert sum(f in ARGV for f in ('--v1', '--v2', '--v3')) <= 1, '--v1, --v2 and --v3 are exclusive'
VERSION = 1 if '--v1' in ARGV else 2 if '--v2' in ARGV else 3   # v3 (the shipped tower) by default
V1, V3 = VERSION == 1, VERSION == 3
geo = __import__({1: 'pharos_geo', 2: 'pharos_v2', 3: 'pharos_v3'}[VERSION])
OUT = None
if '--out' in ARGV:
    i = ARGV.index('--out')
    assert i + 1 < len(ARGV) and not ARGV[i + 1].startswith('--'), '--out needs a path'
    OUT = os.path.abspath(os.path.join(ROOT, ARGV[i + 1]))
RAW = os.path.dirname(OUT) if OUT else os.path.join(ROOT, 'outputs', 'harbour', 'pharos')
PUB = os.path.join(ROOT, 'public', 'harbour')
os.makedirs(RAW, exist_ok=True)
TRI_CEILING = 22000 if V3 else 8179 + 14000   # v1's tower + E18's allowance (PLAN section 7: +~14k tris, one draw)


def gl(v):
    """Blender (x, y, z) -> glTF (x, z, -y)"""
    return [round(v[0], 3), round(v[2], 3), round(-v[1], 3)]


def contract(root, info, st):
    """The anchors the runtime reads by node name (world/lighthouse-system.ts: the beam pivot, the lantern = beam
    origin, the emitters for the fire, the plume and the statue's firelight; beam/beam-light-glsl.ts: the tritons'
    flare band) and E18's budget. A moved pivot must move its runtime constant in the same change: fail here."""
    objs = {o.name: o for o in descendants(root)}
    need = {'pharos': None, 'tower': 'hb_opaque', 'tower_windows': 'hb_window', 'statue': 'hb_opaque',
            'fire_core': 'hb_fire', 'mirror': None, 'mirror_disc': 'hb_mirror', 'mirror_frame': 'hb_opaque',
            'fire_emitter': None, 'lantern': None, 'smoke_emitter': None, 'door': None, 'causeway_gate': None}
    for name, mat in need.items():
        o = objs.get(name)
        assert o is not None, f'missing node {name}'
        assert mat is None or (o.type == 'MESH' and o.data.materials[0].name == mat), f'{name} must be {mat}'
    at = lambda n: objs[n].matrix_world.translation
    near = lambda n, xyz: all(abs(a - b) < 1e-3 for a, b in zip(at(n), xyz))
    assert near('lantern', (0, 0, 88.2)), 'lantern (FIRE_Z, the beam origin) moved'
    assert near('mirror', (0, 0, 87.4)), 'mirror (the beam pivot) moved'
    assert near('fire_emitter', (0, 0, 87.55)), 'fire_emitter moved'
    assert near('smoke_emitter', (0, 0, 96.35)), 'smoke_emitter (plume, statue light) moved'
    assert tuple(objs['mirror'].rotation_euler) == (0.0, 0.0, 0.0), 'the mirror carries no authored tilt'
    assert abs(info['Z_GAL'] - 85.0) < 1e-6, 'gallery floor moved'
    top = max((objs['statue'].matrix_world @ v.co).z for v in objs['statue'].data.vertices)
    assert abs(top - 108.225) < 0.05, f'statue top {top} left the envelope'
    assert st['total'] <= TRI_CEILING, f"{st['total']} triangles > {TRI_CEILING}"
    # the turning mirror stays inside the tholos, level and banked (lighthouse-system.ts tilts it 0.3 rad about glTF x,
    # which is Blender x: the axis map is a proper rotation): under the coffered ceiling (91.65 m), the yoke resting on
    # the pivot ring at the floor (85.0 m)
    from mathutils import Matrix
    for tilt in (0.0, 0.3):
        m = objs['mirror'].matrix_world @ Matrix.Rotation(tilt, 4, 'X')
        for part in ('mirror_disc', 'mirror_frame'):
            o = objs[part]
            zs = [(m @ (o.matrix_local @ v.co)).z for v in o.data.vertices]
            assert max(zs) < 91.6 and min(zs) > 84.75, f'{part} leaves the lantern at tilt {tilt}: {min(zs):.2f}..{max(zs):.2f}'
    if VERSION >= 2:
        # the courtyard braziers (lighthouse-system.ts: brazier_0..3 lights, courtyard_embers coal material)
        for i in range(4):
            assert f'brazier_{i}' in objs and objs[f'brazier_{i}'].type == 'EMPTY', f'missing brazier_{i}'
        ce = objs.get('courtyard_embers')
        assert ce is not None and ce.type == 'MESH' and ce.data.materials[0].name == 'hb_emissive', 'courtyard_embers'
    if V3:
        tide_stone_contract(objs)
    if 'triton_z' in info:
        base, shoulders, crown = info['triton_z']
        # hbPharosFire lights the tritons at 55..64 m above the foot (53.5/66 m feathers): keep the figures in it
        assert 55.0 <= shoulders and crown <= 64.0, f'tritons {info["triton_z"]} outside the flare band'


def tide_stone_contract(objs):
    """P3-B the Tide-Stone (world/tide-stone.ts carves the 30-day PSI record into it by TEXCOORD_0): one hb_opaque mesh
    of <= 60 triangles on the seaward front bastion face (Blender -y, right of the gate), its field inside the bastion
    envelope at z 2.2..5.4, UV u 0..1 left -> right seen from the sea (+x), glTF v 0..1 bottom -> top (+z): Blender V is
    authored 1 - v because the glTF exporter flips V."""
    ts = objs.get('tide_stone')
    assert ts is not None and ts.type == 'MESH' and ts.data.materials[0].name == 'hb_opaque', 'tide_stone must be hb_opaque'
    assert ts.parent is not None and ts.parent.name == 'pharos', 'tide_stone hangs off the pharos root'
    me = ts.data
    me.calc_loop_triangles()
    assert len(me.loop_triangles) <= 60, f'tide_stone: {len(me.loop_triangles)} triangles > 60'
    uv = me.uv_layers.get('UVMap')
    assert uv is not None, 'tide_stone carries no TEXCOORD_0'
    ws = [ts.matrix_world @ v.co for v in me.vertices]
    x0, x1 = min(p.x for p in ws), max(p.x for p in ws)
    z0, z1 = min(p.z for p in ws), max(p.z for p in ws)
    assert 9.0 <= x0 and x1 <= 18.5 and 2.2 - 1e-3 <= z0 and z1 <= 5.4 + 1e-3, f'tide_stone {x0:.2f}..{x1:.2f} x {z0:.2f}..{z1:.2f}'
    assert all(-23.6 <= p.y <= -22.0 for p in ws), 'tide_stone left the front bastion face'
    for poly in me.polygons:
        for li in poly.loop_indices:
            p, (u, v) = ts.matrix_world @ me.vertices[me.loops[li].vertex_index].co, uv.data[li].uv
            assert -1e-6 <= u <= 1 + 1e-6 and -1e-6 <= v <= 1 + 1e-6, f'tide_stone uv ({u}, {v}) outside [0, 1]'
            assert abs(u - (p.x - x0) / (x1 - x0)) < 1e-3 and abs((1 - v) - (p.z - z0) / (z1 - z0)) < 1e-3, 'tide_stone uv axes'
        assert poly.normal.y < -0.9, 'tide_stone faces the sea (-y)'


def srgb8(lin):
    import numpy as np
    s = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(np.clip(lin, 0, 1), 1 / 2.4) - 0.055)
    return np.round(np.clip(s, 0, 1) * 255) / 255


def palette_check(objs):
    """One Scarlet (src/harbour/world/woodblock-palette.ts isAlarmScarlet(), ALARM_SCARLET_BAND): no decorative
    colour may print as alarm scarlet; and the One Warm-Hue rule (inWarmHueGuard: H >= 36 deg or HSL S <= 0.44).
    Every COLOR_0 corner of every colour-bearing mesh (hb_window's COLOR_0 is a lit/warmth/kind encoding, not a
    colour) is taken linear -> sRGB (8-bit, as hex) -> HSL and tested."""
    import numpy as np
    bad, n = [], 0
    for o in objs:
        if o.type != 'MESH' or o.data.materials[0].name == 'hb_window':
            continue
        col = o.data.color_attributes['Col']
        c = np.zeros(len(col.data) * 4, np.float32)
        col.data.foreach_get('color', c)
        rgb = srgb8(c.reshape(-1, 4)[:, :3].astype(np.float64))
        mx, mn = rgb.max(1), rgb.min(1)
        d = mx - mn
        l = (mx + mn) / 2
        s = np.where(d < 1e-6, 0, d / np.maximum(1 - np.abs(2 * l - 1), 1e-9))
        r, g, b = rgb[:, 0], rgb[:, 1], rgb[:, 2]
        h = np.where(mx == r, np.mod((g - b) / np.maximum(d, 1e-9), 6),
                     np.where(mx == g, (b - r) / np.maximum(d, 1e-9) + 2, (r - g) / np.maximum(d, 1e-9) + 4))
        h = np.mod(h * 60 + 360, 360)
        alarm = (d >= 1e-6) & ((h >= 350) | (h <= 30)) & (s >= 0.55) & (d >= 0.30) & (l <= 0.68)
        warm = (d >= 0.02) & ((h >= 335) | (h < 36)) & (s > 0.44)
        n += len(rgb)
        for what, m in (('alarm scarlet', alarm), ('warm-hue guard', warm)):
            if m.any():
                k = int(np.argmax(m))
                bad.append(f'{o.name}: {int(m.sum())} {what} corners, e.g. #{"".join(f"{int(round(x * 255)):02X}" for x in rgb[k])}')
    assert not bad, 'decorative colours break One Scarlet / the warm-hue rule: ' + '; '.join(bad)
    return n


def check_glb(path):
    """A staged GLB must be whole and meshopt-compressed before it may replace a shipped one."""
    with open(path, 'rb') as f:
        data = f.read()
    whole = len(data) >= 20 and struct.unpack_from('<4sII', data) == (b'glTF', 2, len(data))
    g = json.loads(data[20:20 + struct.unpack_from('<I', data, 12)[0]]) if whole else {}
    if 'EXT_meshopt_compression' not in g.get('extensionsUsed', []):
        raise SystemExit(f'{path}: not a complete meshopt GLB; nothing was published')


def install(pairs):
    """Publish validated (staged, public) files: copy them all beside their targets, then rename. A failed export or a
    full disk leaves every shipped file whole."""
    temps = [(src, dst, f'{dst}.{os.getpid()}.tmp') for src, dst in pairs]
    try:
        for src, _, tmp in temps:
            shutil.copyfile(src, tmp)
        for _, dst, tmp in temps:
            os.replace(tmp, dst)
    finally:
        for _, _, tmp in temps:
            if os.path.exists(tmp):
                os.remove(tmp)


reset_scene()
root, info = geo.build()
root['runtime'] = ('pharos: rotate node "mirror" about up (beam along its +Z); "lantern" = fire height (beam origin); '
                   'fire_core = ember bed (hb_fire); mirror_disc = polished face (hb_mirror)')
bpy.context.view_layer.update()
objs = descendants(root)
st = geo.stats(root)
contract(root, info, st)
ao = {}
import pharos_bake
if not V1 and '--no-ao' not in ARGV:
    ao = pharos_bake.bake_ao([o for o in objs if o.name == 'tower'])     # the gilt Helios stays bright (no AO)
for o in objs:                                                          # the AO border weights never ship
    if o.type == 'MESH' and '_PAINT' in o.data.attributes:
        o.data.attributes.remove(o.data.attributes['_PAINT'])
warm = pharos_bake.warm_safe(objs) if V3 else None                      # stored 8-bit colours, after the AO shade
palette = palette_check(objs) if V3 else None                           # after the bake: AO shade is checked too
print('PHAROS_CONTRACT ok', json.dumps(dict(version=VERSION, tris=st['total'], ceiling=TRI_CEILING, palette_corners=palette,
                                            warm_safe=warm)))
bpy.ops.object.select_all(action='DESELECT')
for o in objs:
    o.select_set(True)
bpy.context.view_layer.objects.active = root
stem = os.path.splitext(os.path.basename(OUT))[0] if OUT else 'lighthouse'
raw = os.path.join(RAW, stem + '.raw.glb')
bpy.ops.export_scene.gltf(filepath=raw, export_format='GLB', use_selection=True, export_apply=False,
                          export_vertex_color='NAME', export_vertex_color_name='Col', export_all_vertex_colors=False,
                          export_attributes=False, export_extras=True, export_yup=True, export_morph=False,
                          export_materials='EXPORT', export_normals=True, export_texcoords=True,
                          export_image_format='NONE', export_animations=False)
nodes = {o.name: gl(o.matrix_world.translation) for o in objs if o.type == 'EMPTY'}
out = OUT or os.path.join(PUB, 'lighthouse.glb')
staged = os.path.join(RAW, stem + '.staged.glb')
r = subprocess.run(['npx', '--yes', '@gltf-transform/cli@4.1.1', 'meshopt', raw, staged], capture_output=True, text=True, timeout=600, cwd=ROOT)
if r.returncode != 0:
    print('MESHOPT failed', r.stderr[-800:])
    raise SystemExit(1)
check_glb(staged)
published = [(staged, out)]
if '--no-compress' not in ARGV:
    with open(staged, 'rb') as fh:
        data = fh.read()
    with open(staged + '.gz', 'wb') as fh:
        fh.write(gzip.compress(data, 9, mtime=0))
    published.append((staged + '.gz', out + '.gz'))
install(published)
bbox = None
ms = [o for o in objs if o.type == 'MESH']
if ms:
    from mathutils import Vector
    pts = [o.matrix_world @ v.co for o in ms for v in o.data.vertices]
    lo = [round(min(p[i] for p in pts), 3) for i in range(3)]
    hi = [round(max(p[i] for p in pts), 3) for i in range(3)]
    bbox = dict(min=lo, max=hi, size=[round(b - a, 3) for a, b in zip(lo, hi)])
report = dict(version=VERSION, tris=st, nodes=nodes, ao=ao, warm_safe=warm, bbox_blender_m=bbox,
              bytes=os.path.getsize(out), bytes_gz=os.path.getsize(out + '.gz') if os.path.exists(out + '.gz') else None,
              info={k: (round(v, 2) if isinstance(v, float) else v) for k, v in info.items()},
              kb=round(os.path.getsize(out) / 1024, 1), kb_raw=round(os.path.getsize(raw) / 1024, 1))
json.dump(report, open(os.path.join(RAW, (stem + '.' if OUT else '') + 'export.json'), 'w'), indent=1)
print('PHAROS_EXPORT', json.dumps(report))
