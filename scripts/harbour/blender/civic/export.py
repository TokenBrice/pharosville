"""Harbour civic kit - build and export every civic GLB (+ hull construction stages), meshopt them, write the manifest.

    blender -b --factory-startup -P scripts/harbour/blender/civic/export.py [-- --only mint,burn] [--no-compress]
    npm run harbour:compress        # then: .glb -> .glb.gz next to each file

Raw GLBs (--no-compress) -> outputs/harbour/civic/raw/ (scratch)
Runtime  -> public/harbour/civic/<file>.glb (EXT_meshopt_compression) + public/harbour/civic/manifest.json
Every GLB is compressed and checked in a private staging directory first; only a complete set is published.
--no-compress publishes nothing: its manifest goes to outputs/harbour/civic/raw/manifest.json.
"""
import sys, os, json, math, subprocess, contextlib, fcntl, shutil, struct
import tempfile
sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import bpy
import cv_lib
from cv_lib import descendants, tri_count, reset_scene, CHAINS
import hb_lib
from cv_build import BUILDERS, FOOT

ROOT = os.path.abspath(os.path.join(HERE, '..', '..', '..', '..'))
OUTPUT = os.path.join(ROOT, 'outputs', 'harbour', 'civic')
OUT = os.path.join(ROOT, 'public', 'harbour', 'civic')
os.makedirs(OUTPUT, exist_ok=True)
os.makedirs(OUT, exist_ok=True)
ARGV = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
ONLY = set(ARGV[ARGV.index('--only') + 1].split(',')) if '--only' in ARGV else None
COMPRESS = '--no-compress' not in ARGV
BUDGET = {'mint': 12000, 'shipyard': 20000, 'hull-stages': 6000}


def gl(v):
    """Blender (x, y, z) -> glTF (x, z, -y)"""
    return [round(v[0], 3), round(v[2], 3), round(-v[1], 3)]


def fname(kind):
    return kind.replace(':', '-') + '.glb'


def ensure_materials():
    hb_lib.ensure_export_materials()
    for nm, col, em in (('hb_window', (0.13, 0.19, 0.24), (1.0, 0.68, 0.34)), ('hb_emissive', (0.3, 0.3, 0.28), (1.0, 0.6, 0.25)),
                        ('hb_crest', (0.94, 0.91, 0.84), None)):
        m = bpy.data.materials.get(nm) or bpy.data.materials.new(nm)
        try:
            m.use_nodes = True
        except Exception:
            pass
        p = m.node_tree.nodes.get('Principled BSDF')
        p.inputs['Base Color'].default_value = (*col, 1)
        p.inputs['Roughness'].default_value = 0.6
        if em:
            p.inputs['Emission Color'].default_value = (*em, 1); p.inputs['Emission Strength'].default_value = 1.0


def export(root, name):
    objs = descendants(root)
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = root
    path = os.path.join(RAW, name)
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_apply=False,
                              export_vertex_color='NAME', export_vertex_color_name='Col', export_all_vertex_colors=False,
                              export_attributes=True, export_extras=True, export_yup=True, export_morph=False,
                              export_materials='EXPORT', export_normals=True, export_image_format='NONE', export_animations=False)
    return path, tri_count(objs)


def node_info(root):
    out = []
    for o in descendants(root)[1:]:
        e = dict(name=o.name, origin=gl(o.matrix_world.translation))
        if o.parent is not root:
            e['parent'] = o.parent.name
        if any(abs(a) > 1e-6 for a in o.rotation_euler):
            e['rotation_x_rad_gltf'] = round(o.rotation_euler.x, 4)   # +x rotation pitches local +Z (glTF) downward
        if o.type == 'MESH':
            e['material'] = o.data.materials[0].name if o.data.materials else None
            e['tris'] = tri_count([o])
        else:
            e['empty'] = True
        for k in ('anim', 'crest', 'toe_gltf', 'points_gltf', 'span_slips'):
            if k in o.keys():
                v = o[k]
                e[k] = list(v) if hasattr(v, '__len__') and not isinstance(v, str) else v
        out.append(e)
    return out


AO_SKIP_KINDS = {'hull-stages'}     # four alternative stages in one place: they must not shade one another


def bake_ao(root, distance=4.0, samples=48, strength=0.6):
    """E15 (O6-I5): baked architectural AO. Each static hb_opaque face takes the open share of a cosine-weighted
    hemisphere of `samples` rays from its centre (`distance` m, the whole building occluding) into its colour,
    rgb x (1 - strength x occlusion); the alpha (pattern id) is kept. Per face, not per vertex as the island's Cycles
    bake: the kit's interpenetrating pieces bury many corners, and a buried corner would shade its whole face black.
    Windows, lamps and fire, crests, awning cloth and every animated node are left as they are; cornices, colonnades,
    reveals and eaves read as carved. No runtime cost."""
    import bmesh
    import numpy as np
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree
    bpy.context.view_layer.update()
    allbm = bmesh.new()
    for o in descendants(root):
        if o.type == 'MESH':
            m_ = o.data.copy(); m_.transform(o.matrix_world); allbm.from_mesh(m_); bpy.data.meshes.remove(m_)
    bvh = BVHTree.FromBMesh(allbm)
    allbm.free()
    ga = math.pi * (3.0 - math.sqrt(5.0))
    hemi = [Vector((math.sqrt((i + 0.5) / samples) * math.cos(i * ga), math.sqrt((i + 0.5) / samples) * math.sin(i * ga),
                    math.sqrt(1.0 - (i + 0.5) / samples))) for i in range(samples)]
    for o in descendants(root):
        if o.type != 'MESH' or not o.data.materials or o.data.materials[0] is None or o.data.materials[0].name != 'hb_opaque':
            continue
        if 'anim' in o.keys() or o.data.color_attributes.get('Col') is None or not len(o.data.polygons):
            continue
        me = o.data
        col = me.color_attributes['Col']
        c = np.zeros(len(me.loops) * 4, np.float32); col.data.foreach_get('color', c); c = c.reshape(-1, 4)
        mw = o.matrix_world; nm = mw.to_3x3().inverted_safe().transposed()
        occ_all = []
        for poly in me.polygons:
            n = (nm @ poly.normal).normalized()
            if n.length < 0.5:
                continue
            p0 = mw @ poly.center + n * 0.02
            t = n.orthogonal().normalized(); b = n.cross(t)
            hits = sum(1 for d in hemi if bvh.ray_cast(p0, t * d.x + b * d.y + n * d.z, distance)[0] is not None)
            occ = hits / samples
            occ_all.append(occ)
            c[list(poly.loop_indices), :3] *= 1.0 - strength * occ
        col.data.foreach_set('color', c.ravel())
        print('AO baked', root.name, o.name, 'mean occlusion', round(float(np.mean(occ_all)), 3))


def compress(src, dst):
    cmd = ['npx', '-y', '@gltf-transform/cli@4.1.1', 'meshopt', src, dst, '--level', 'medium']
    r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
    if r.returncode != 0:
        print('COMPRESS FAIL', dst, r.stderr[-800:])
        raise SystemExit(1)
    check_glb(dst)


def check_glb(path):
    """A staged GLB must be whole and meshopt-compressed before it may replace a shipped one."""
    with open(path, 'rb') as f:
        data = f.read()
    whole = len(data) >= 20 and struct.unpack_from('<4sII', data) == (b'glTF', 2, len(data))
    g = json.loads(data[20:20 + struct.unpack_from('<I', data, 12)[0]]) if whole else {}
    if 'EXT_meshopt_compression' not in g.get('extensionsUsed', []):
        raise SystemExit(f'{path}: not a complete meshopt GLB; nothing was published')


def install(pairs):
    """Stage the complete set beside its destinations, manifest last. Keep the old inodes until every swap succeeds."""
    temps, backups, done = [], {}, []
    try:
        for src, dst in pairs:
            tmp = f'{dst}.{os.getpid()}.tmp'
            temps.append((tmp, dst))
            shutil.copyfile(src, tmp)
            if os.path.exists(dst):
                backup = tmp + '.bak'
                os.link(dst, backup)
                backups[dst] = backup
        for tmp, dst in temps:
            os.replace(tmp, dst)
            done.append(dst)
    except BaseException:
        failed = []
        for dst in reversed(done):
            backup = backups.pop(dst, None)  # retain this backup if restoration itself fails
            try:
                if backup is None:
                    os.unlink(dst)
                else:
                    os.replace(backup, dst)
            except OSError as error:
                failed.append((dst, backup, str(error)))
        if failed:
            raise RuntimeError(f'Incomplete rollback (destination, backup, error): {failed}')
        raise
    finally:
        for tmp, _ in temps:
            if os.path.exists(tmp):
                os.unlink(tmp)
        for backup in backups.values():
            os.unlink(backup)


@contextlib.contextmanager
def manifest_lock():
    """Held around every read-merge-write of civic/manifest.json, so parallel exporters keep each other's entries.
    Build and compress outside it."""
    with open(os.path.join(ROOT, 'outputs', 'harbour', '.civic-manifest.lock'), 'w') as f:
        fcntl.flock(f, fcntl.LOCK_EX)    # released when the file closes, a crash included
        yield


def write_manifest(path, M, pairs=()):
    """The civic manifest's own format: one-space indent, no final newline."""
    tmp = f'{path}.{os.getpid()}.manifest.tmp'
    try:
        with open(tmp, 'w', encoding='utf-8', newline='\n') as f:
            json.dump(M, f, indent=1)
        install([*pairs, (tmp, path)])
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


MAN_PATH = os.path.join(OUT, 'manifest.json')
MANIFEST = dict(
    version=1,
    style='Classical harbour - civic kit (Ptolemaic Alexandria: stoas, temple fronts, terracotta, painted polychromy, bronze)',
    generator='scripts/harbour/blender/civic/export.py (lookdev: scripts/harbour/blender/civic/lineup.py)',
    axes='glTF: +x right, +y up, +z FRONT (the water / camera side); origin at the plot centre on the plot ground (y = 0 is the '
         'terrain the plot sits on; each plot has a 1.5-2.6 m ashlar skirt below y = 0 for uneven ground); metres. '
         'Waterfront plots (shipyard, burn) assume sea level y = -2.4 (layout quayY 2.4).',
    materials=dict(
        hb_opaque='COLOR_0.rgb = albedo, COLOR_0.a = pattern id / 16 (style C table, same as the kit).',
        hb_window='COLOR_0.r = lit (0 dark room .. 1), COLOR_0.g = warmth; one connected piece = one pane (prepareWindowGeometry).',
        hb_emissive='Fire, furnace mouths, coal beds, lamps: emissive x uLamp (sodium/fire orange). Animated glow nodes are named.',
        hb_cover='Awnings: COLOR_0.rgb = shade (alternating 1.0 / 0.78 stripes); final colour = chain colour x shade.',
        hb_crest='crest_panel only: TEXCOORD_0 = the crest square [0,1]^2, upright and readable from the front (+z). Many '
                 'public/chains/*.svg are white-on-transparent: composite them on the chain colour.'),
    chains={k: v for k, v in CHAINS.items()},
    kinds={},
)

# Explicit raw-only builds keep their scratch files for the lineup tools.
with (tempfile.TemporaryDirectory(dir=OUTPUT) if COMPRESS else contextlib.nullcontext(OUTPUT)) as work:
    RAW = os.path.join(work, 'raw')
    STAGED = os.path.join(work, 'staged')
    os.makedirs(RAW, exist_ok=True)
    if COMPRESS:
        os.makedirs(STAGED)

    report = []
    for kind, fn in BUILDERS.items():
        if ONLY and kind not in ONLY:
            continue
        reset_scene(); ensure_materials()
        root, info = fn()
        if kind not in AO_SKIP_KINDS and '--no-ao' not in ARGV:
            bake_ao(root)
        name = fname(kind)
        path, tris = export(root, name)
        budget = BUDGET.get(kind, 6000)
        e = dict(file=name, footprint=list(FOOT[kind]) if kind != 'hull-stages' else None, tris=tris, budget=budget,
                 nodes=node_info(root))
        e.update(info)
        MANIFEST['kinds'][kind] = e
        report.append((name, tris, budget))

    for r in report:
        print(f'EXPORT {r[0]:36s} tris={r[1]:6d} budget={r[2]:6d} {"OVER" if r[1] > r[2] else "ok"}')
    if COMPRESS:
        for r in report:
            compress(os.path.join(RAW, r[0]), os.path.join(STAGED, r[0]))
        for e in MANIFEST['kinds'].values():
            e['kb'] = round(os.path.getsize(os.path.join(STAGED, e['file'])) / 1024, 1)
        with manifest_lock():
            if ONLY and os.path.exists(MAN_PATH):    # merge the rebuilt kinds into the manifest as it stands now
                with open(MAN_PATH, encoding='utf-8') as f:
                    M = json.load(f)
                M['kinds'].update(MANIFEST['kinds'])
            else:
                M = MANIFEST
            pairs = [(os.path.join(STAGED, r[0]), os.path.join(OUT, r[0])) for r in report]
            write_manifest(MAN_PATH, M, pairs)
        print('manifest written', MAN_PATH)
    else:
        write_manifest(os.path.join(RAW, 'manifest.json'), MANIFEST)
        print('raw export only; scratch manifest', os.path.join(RAW, 'manifest.json'))
