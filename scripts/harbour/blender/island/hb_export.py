"""The Harbour v2 - exports (exec'd after land/town/dress; boats/sky/sea are never exported).

public/harbour/island.glb
  - static island merged per material into a few spatial chunks: hb_opaque / hb_window / hb_emissive
    (COLOR_0: rgb = albedo x baked AO, a = pattern id / 16, style C contract)
  - named runtime nodes kept separate: tide_board (flat board, UV u = hour 0..24, v = up), storm_mast (+ empties
    storm_mast_cone_n0..4 / _s0..4), tide_gauge (+ tide_gauge_level), slipway
(P6: public/harbour/lighthouse.glb, the Pharos of Alexandria, has its own builder: scripts/harbour/blender/pharos)
outputs/harbour/island/window_lights.json  - layout lights (windows grouped per building + lamps)
"""
import subprocess
EXPORT_NORMALS = '--no-normals' not in ARGV    # the runtime material port reads NORMAL (patterns + lighting)
# E02 (V7): the mainland ('shakkei') is the sky card's painted ridges alone at runtime: it leaves the export.
# 'mooring': the fleet places its kit buoy on every layout mooring and E04 recedes it with distance; a baked twin here
# never receded (the far specks on the Roads), so the buoys belong to the fleet alone. Both stay in the key-art renders.
EXPORT_SKIP_FAMILIES = {'keyart', 'life_keyart', 'sky', 'sea', 'fx', 'beam', 'life', 'shakkei', 'mooring'}
OUT_PUB = os.path.join(ROOT, 'public/harbour')
os.makedirs(OUT_PUB, exist_ok=True)
t_exp = time.time()
bpy.context.view_layer.update()
# free the runtime names: the scene's source objects step aside so export nodes get the exact names
for _n in ('tide_board', 'tide_board_frame', 'storm_mast', 'tide_gauge', 'slipway', 'pharos', 'shakkei', 'pharos_lamp', 'lantern', 'lens'):
    _o = bpy.data.objects.get(_n)
    if _o is not None:
        _o.name = _n + '_src'


def is_pharos(ob):
    p = ob
    while p is not None:
        if p.name in ('pharos', 'pharos_src'):
            return True
        p = p.parent
    return False


def is_named(ob):
    p = ob
    while p is not None:
        if p.name.replace('_src', '') in ('tide_board', 'tide_board_frame', 'storm_mast', 'tide_gauge', 'slipway'):
            return p.name.replace('_src', '')
        p = p.parent
    return None


TERRAIN_PREFIXES = (
    'land_terrain', 'land_cliffs', 'land_boulders', 'land_lichen',
    'land_paths', 'land_roads', 'pharos_islet_', 'strata_outcrops',
    'land_threshing', 'sanctuary_paving',
)
SPLIT_PREFIXES = (
    'land_terrain', 'land_cliffs', 'strata_outcrops', 'land_boulders', 'land_lichen',
    'trees_', 'veg_', 'land_', 'field_walls', 'terrace_lips', 'terrace_coping_rural',
    'terrace_stairs', 'quay_toe_walls', 'quay_toe_coping',
)


def mat_role(m, ob=None):
    if m is None:
        role = 'hb_opaque'
    else:
        n = m.name
        if n == 'M_window':
            return 'hb_window'
        if n in ('lamp', 'beacon_red', 'lens', 'riding'):
            return 'hb_emissive'
        if n == 'lantern_glass':
            return 'hb_glass'
        if n == 'M_kit':
            role = 'hb_opaque'
        else:
            return None
    if role == 'hb_opaque' and ob is not None and ob.name.startswith(TERRAIN_PREFIXES):
        return 'hb_terrain'
    return role


def family_of(ob):
    p = ob
    while p is not None:
        if 'family' in p:
            return p['family']
        p = p.parent
    return None


# ------------------------------------------------------------------ export materials (simple, named per contract)
# Free exact export material names in case imported wreck GLBs registered stale hb_* materials
for _mn in ('hb_terrain', 'hb_opaque', 'hb_window', 'hb_emissive', 'hb_glass'):
    _old = bpy.data.materials.get(_mn)
    if _old is not None:
        _old.name = _mn + '_imp'

EXP_MAT = {}
for nm, col, em in (
    ('hb_terrain', (1, 1, 1), None),
    ('hb_opaque', (1, 1, 1), None),
    ('hb_window', (0.13, 0.19, 0.24), PAL['sodium']),
    ('hb_emissive', (0.3, 0.3, 0.28), PAL['sodium']),
    ('hb_glass', (0.75, 0.84, 0.85), None),
):
    m = bpy.data.materials.new(nm)
    m.use_nodes = True
    p = m.node_tree.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = (*col, 1)
    p.inputs['Roughness'].default_value = 0.92 if nm == 'hb_terrain' else (0.8 if nm == 'hb_opaque' else 0.1)
    if nm in ('hb_terrain', 'hb_opaque'):
        at = m.node_tree.nodes.new('ShaderNodeVertexColor'); at.layer_name = 'Col'
        m.node_tree.links.new(at.outputs['Color'], p.inputs['Base Color'])
    if em:
        p.inputs['Emission Color'].default_value = (*em, 1); p.inputs['Emission Strength'].default_value = 1.0
    if nm == 'hb_glass':
        p.inputs['Alpha'].default_value = 0.35
    EXP_MAT[nm] = m

EXC = bpy.data.collections.new('EXPORT'); scene.collection.children.link(EXC)
# B24 (S12-I5): the runtime export drops the 2-6 cm edge bevels. The fixed camera never resolves them (about 0.3 m a
# pixel at the landing, 4 cm at the closest zoom) and they cost a fifth of the island's vertices (3.7x on every box:
# the civic-pad and terrace walls, mole crests, benches, crates, lamp pillars). The key-art renders keep them.
BEVELS_OFF = [md for ob in scene.objects if ob.type == 'MESH' for md in ob.modifiers if md.type == 'BEVEL' and md.show_viewport]
for _md in BEVELS_OFF:
    _md.show_viewport = False
bpy.context.view_layer.update()
dg = bpy.context.evaluated_depsgraph_get()


def baked_copy(ob, name, local_to=None):
    """Evaluated (modifiers applied) mesh copy in world space (or relative to `local_to` matrix)."""
    ev = ob.evaluated_get(dg)
    me = bpy.data.meshes.new_from_object(ev, preserve_all_data_layers=True, depsgraph=dg)
    M_ = ob.matrix_world if local_to is None else local_to.inverted() @ ob.matrix_world
    me.transform(M_)
    if M_.is_negative:
        me.flip_normals()
    o = bpy.data.objects.new(name, me)
    EXC.objects.link(o)
    return o


def ensure_col(me):
    if me.color_attributes.get('Col') is None:
        a = me.color_attributes.new('Col', 'FLOAT_COLOR', 'CORNER')
        buf = np.ones(len(me.loops) * 4, np.float32)
        a.data.foreach_set('color', buf)
    else:
        a = me.color_attributes['Col']
        if a.domain != 'CORNER' or a.data_type != 'FLOAT_COLOR':
            # convert by sampling
            pass
    for extra in [c.name for c in me.color_attributes if c.name != 'Col']:
        me.color_attributes.remove(me.color_attributes[extra])
    for uv in list(me.uv_layers):
        me.uv_layers.remove(uv)


def single_material(o, mat):
    """One slot, every face on it (one primitive = one draw)."""
    me = o.data
    me.polygons.foreach_set('material_index', [0] * len(me.polygons))
    me.materials.clear()
    me.materials.append(mat)


def join(objs, name):
    if not objs:
        return None
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = name; o.data.name = name
    return o


# ------------------------------------------------------------------ 08-T3 (prettier): per-vertex sway weight (_SWAY)
# A weight 0..1 per vertex (stored x100 as a BYTE) that the runtime kit material (world/sway.ts) multiplies into its wind sway: leaf vertices weigh
# by height above the ground (0 at the trunk, ~1 at a tall crown's top) times a per-family stiffness (pines barely move,
# cypress spires nod); objects may set 'sway' (k), 'sway_mode' ('ground' | 'hang': cloth, 1 at the hem, 0 on its line) and
# 'sway_span' (m). Every exported mesh carries the attribute (zeros elsewhere), so the merged chunks share one layout.
SWAY_K = dict(tree_pine=0.3, tree_cypress=0.8, tree_olive=0.6, tree_fig=0.6, tree_pomegranate=0.6, tree_plane=0.5,
              tree_almond=0.6, veg=0.45)
SWAY_LEAF_PIDS = (8, 14)
_HG = {}


def _ground(x, y):
    k = (int(round(x)), int(round(y)))
    z = _HG.get(k)
    if z is None:
        z = _HG[k] = (terrain.height(*k) if point_in_poly(k[0], k[1], COAST) else 0.0)
    return z


def bake_sway(o, src, fam):
    me = o.data
    n = len(me.vertices)
    w = np.zeros(n, np.float32)
    k = src.get('sway')
    explicit = k is not None
    if not explicit:
        k = SWAY_K.get(fam, 0.4 if (fam or '').startswith(('tree', 'veg')) else 0.0)
    if k and n:
        co = np.zeros(n * 3, np.float32); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
        sel = np.ones(n, bool)
        if not explicit:
            col = me.color_attributes.get('Col')
            a = np.zeros(len(me.loops) * 4, np.float32); col.data.foreach_get('color', a)
            pid = np.rint(a.reshape(-1, 4)[:, 3] * 16.0)
            li = np.zeros(len(me.loops), np.int64); me.loops.foreach_get('vertex_index', li)
            sel = np.zeros(n, bool); sel[li[np.isin(pid, SWAY_LEAF_PIDS)]] = True
        mode = src.get('sway_mode', 'ground'); span = float(src.get('sway_span', 9.0))
        if mode == 'hang':          # cloth: each loose piece swings from its top edge (mesh islands)
            bm = bmesh.new(); bm.from_mesh(me); bm.verts.ensure_lookup_table()
            seen = np.zeros(n, bool)
            for v0 in bm.verts:
                if seen[v0.index]:
                    continue
                comp, stack = [], [v0]; seen[v0.index] = True
                while stack:
                    v = stack.pop(); comp.append(v.index)
                    for e in v.link_edges:
                        o2 = e.other_vert(v)
                        if not seen[o2.index]:
                            seen[o2.index] = True; stack.append(o2)
                zc = co[comp, 2]; zt = zc.max()
                w[comp] = np.clip((zt - zc) / max(span, 1e-3), 0.0, 1.0)
            bm.free()
        else:
            idx = np.nonzero(sel)[0]
            zg = np.array([_ground(co[i, 0], co[i, 1]) for i in idx], np.float32)
            height = np.clip((co[idx, 2] - zg) / span, 0.0, 1.0)
            if not np.isfinite(height).all():
                raise ValueError(f'Invalid sway heights on {o.name}')
            w[idx] = height.astype(np.float64) ** 1.3
        w *= float(k)
        w[~sel] = 0.0
    at = me.attributes.new('_sway', 'INT8', 'POINT')          # glTF BYTE (1 B/vertex): weight x 100, 0..100
    at.data.foreach_set('value', np.rint(np.clip(w, 0.0, 1.0) * 100.0).astype(np.int32))


# ------------------------------------------------------------------ gather the static island
CHUNK = lambda x, y: ('w' if x < 0 else 'e') + ('s' if y < 60 else 'n')
groups = {}
named_parts = {}
src_count = 0
MIRROR_SOFFIT_OBJS = {'causeway_soffits', 'causeway_deck', 'pier_slab', 'pier_planks', 'pier_frame'}
for ob in list(scene.objects):
    if ob.type != 'MESH' or ob.users_collection[0] == EXC or ob.hide_render:
        continue
    if ob.instance_type == 'COLLECTION':
        continue
    fam = family_of(ob)
    if fam in EXPORT_SKIP_FAMILIES or is_pharos(ob):
        continue
    if any(c.name in ('sky',) for c in ob.users_collection):
        continue
    role = mat_role(ob.data.materials[0] if ob.data.materials else None, ob)
    if role is None:
        continue
    nm = is_named(ob)
    o = baked_copy(ob, ob.name + '_x')
    ensure_col(o.data)
    if role == 'hb_opaque' and not nm and ob.name in MIRROR_SOFFIT_OBJS and len(o.data.polygons):
        mk = o.data.attributes.new('_mkeep', 'INT', 'FACE')
        mk.data.foreach_set('value', np.ones(len(o.data.polygons), np.int32))
    # Only hb_opaque static chunks carry _sway (for swaying laundry/ivy/maquis); hb_terrain, hb_window,
    # hb_emissive, and zero-sway named runtime nodes omit _sway cleanly for smaller GLB & clean static-merge!
    if role == 'hb_opaque' and not nm:
        bake_sway(o, ob, fam)
    if nm:
        if ob.name == 'tide_board_src':
            named_parts.setdefault('tide_board', []).append((role, o, ob))
        else:
            named_parts.setdefault(nm, []).append((role, o, ob))
        continue
    c = ob.matrix_world.translation
    if ob.name.startswith(SPLIT_PREFIXES):
        # big multi-region meshes: split by chunk via bmesh after the join
        key = ('split', role)
    else:
        bb = [ob.matrix_world @ Vector(v) for v in ob.bound_box]
        cx_ = sum(v.x for v in bb) / 8; cy_ = sum(v.y for v in bb) / 8
        key = (CHUNK(cx_, cy_), role)
    groups.setdefault(key, []).append(o)
    src_count += 1
print('EXPORT gathered', src_count, 'objects')


def split_by_chunk(o, role):
    """Split a joined mesh by face-centre chunk into 4 objects."""
    me = o.data
    out = {}
    for ck in ('ws', 'wn', 'es', 'en'):
        bm = bmesh.new(); bm.from_mesh(me)
        dead = [f for f in bm.faces if CHUNK(f.calc_center_median().x, f.calc_center_median().y) != ck]
        bmesh.ops.delete(bm, geom=dead, context='FACES')
        if len(bm.faces) == 0:
            bm.free(); continue
        m2 = bpy.data.meshes.new(f'{o.name}_{ck}')
        bm.to_mesh(m2); bm.free()
        o2 = bpy.data.objects.new(m2.name, m2); EXC.objects.link(o2)
        out[ck] = o2
    bpy.data.objects.remove(o, do_unlink=True)
    return out


final = {}
split_roles = {}
for key, objs in groups.items():
    if key[0] == 'split':
        j = join(objs, f'split_{key[1]}')
        for ck, o2 in split_by_chunk(j, key[1]).items():
            final.setdefault((ck, key[1]), []).append(o2)
    else:
        final.setdefault(key, []).extend(objs)
CHUNK_OBJS = []
for (ck, role), objs in sorted(final.items()):
    o = join(objs, f'island_{ck}_{role[3:]}')
    single_material(o, EXP_MAT[role])
    o['role'] = role
    if role == 'hb_opaque':
        _sw = o.data.attributes.get('_sway')
        if _sw is not None and len(o.data.vertices):
            _vals = np.zeros(len(o.data.vertices), np.int32)
            _sw.data.foreach_get('value', _vals)
            _nz = int(np.count_nonzero(_vals))
            print(f'  SWAY {o.name}: {_nz}/{len(_vals)} verts')
            if _nz == 0:
                o.data.attributes.remove(_sw)
    CHUNK_OBJS.append(o)

# named runtime nodes: one mesh each (+ their empties re-created under an export root)
NAMED_OUT = []
for nm, parts in named_parts.items():
    by_role = {}
    for role, o, src in parts:
        by_role.setdefault(role, []).append(o)
    for role, objs in by_role.items():
        o = join(objs, f'{nm}_mesh' if len(by_role) == 1 else f'{nm}_{role[3:]}')
        single_material(o, EXP_MAT[role])
        NAMED_OUT.append(o)
# tide_board keeps its UVs (u = hour, v = up): rebuild it straight from the source
tb_src = bpy.data.objects.get('tide_board_src')
if tb_src is not None:
    keep = []
    for o in NAMED_OUT:
        if o.name == 'tide_board_mesh':
            bpy.data.objects.remove(o, do_unlink=True)
        else:
            keep.append(o)
    NAMED_OUT = keep
    me = tb_src.data.copy(); me.transform(tb_src.matrix_world)
    tbo = bpy.data.objects.new('tide_board', me); EXC.objects.link(tbo)
    me.materials.clear(); me.materials.append(EXP_MAT['hb_opaque'])
    tbo['runtime'] = 'tide board: 24 hourly bars drawn on UV (u = hour 0..24 left->right, v = up)'
    NAMED_OUT.append(tbo)
# empties: storm-mast cone stations, tide-gauge level, named roots
for src_root in ('storm_mast', 'tide_gauge', 'slipway'):
    r = bpy.data.objects.get(src_root + '_src')
    if r is None:
        continue
    e = bpy.data.objects.new(src_root + '_node', None); EXC.objects.link(e)
    e.matrix_world = r.matrix_world.copy()
    e['runtime'] = {'storm_mast': 'hoist cones at storm_mast_cone_n0..4 / _s0..4 (top -> down)',
                    'tide_gauge': 'tide_gauge_level marks mean sea level on the gauge board',
                    'slipway': 'launch cradle origin; launchPath in layout.zones.slipway'}[src_root]
    for ch in r.children:
        if ch.type == 'EMPTY':
            e2 = bpy.data.objects.new(ch.name, None); EXC.objects.link(e2)
            e2.parent = e; e2.matrix_world = ch.matrix_world.copy()
    for o in NAMED_OUT:
        if o.name.startswith(src_root) and o.parent is None:
            mw = o.matrix_world.copy(); o.parent = e; o.matrix_world = mw
    NAMED_OUT.append(e)
    # the runtime looks the node up by its plain name
    e.name = src_root

# ------------------------------------------------------------------ baked AO -> vertex colour (Cycles, GPU when available)
def bake_ao(objs, distance=7.0, samples=48, strength=0.8):
    scene.render.engine = 'CYCLES'
    try:
        prefs = bpy.context.preferences.addons['cycles'].preferences
        for dev_type in ('OPTIX', 'CUDA'):
            try:
                prefs.compute_device_type = dev_type
                prefs.get_devices()
                if any(d.type == dev_type for d in prefs.devices):
                    for d in prefs.devices:
                        d.use = d.type == dev_type
                    scene.cycles.device = 'GPU'
                    break
            except Exception:
                continue
    except Exception as e:
        print('cycles prefs', e)
    scene.cycles.samples = samples
    if scene.world is None:
        scene.world = bpy.data.worlds.new('bakeW')
    scene.world.light_settings.distance = distance
    # occluders: every chunk + named node is in EXC (visible); hide the source scene so nothing double-occludes
    for ob in scene.objects:
        if ob.users_collection and ob.users_collection[0] != EXC:
            ob.hide_render = True
    for o in objs:
        me = o.data
        if not len(me.polygons):
            continue
        ao = me.color_attributes.new('AO', 'FLOAT_COLOR', 'CORNER')
        me.color_attributes.active_color = ao
        bpy.ops.object.select_all(action='DESELECT')
        o.select_set(True); bpy.context.view_layer.objects.active = o
        n = len(me.loops)
        a = None
        for _try in range(2):
            try:
                bpy.ops.object.bake(type='AO', target='VERTEX_COLORS', margin=0)
                a = np.zeros(n * 4, np.float32); ao.data.foreach_get('color', a); a = a.reshape(-1, 4)
            except Exception as e:
                print('AO bake failed on', o.name, e)
                a = None
            # the GPU bake can fail or come back all black (Blender 5.2 on CUDA/OptiX, a busy GPU): the CPU from here on
            if scene.cycles.device == 'GPU' and (a is None or not a[:, 0].any()):
                print('AO bake: no GPU result, baking on the CPU')
                scene.cycles.device = 'CPU'
                bpy.context.preferences.addons['cycles'].preferences.compute_device_type = 'NONE'
                continue
            break
        if a is None or not np.isfinite(a).all() or not a[:, 0].any():
            raise RuntimeError(f'Invalid AO bake on {o.name}')
        c = np.zeros(n * 4, np.float32); col = me.color_attributes['Col']; col.data.foreach_get('color', c); c = c.reshape(-1, 4)
        occ = np.clip(a[:, 0], 0, 1)
        k = 1.0 - strength * (1.0 - occ)
        c[:, :3] *= k[:, None]
        col.data.foreach_set('color', c.ravel())
        me.color_attributes.remove(me.color_attributes['AO'])
        me.color_attributes.active_color = me.color_attributes['Col']
        print('AO baked', o.name, round(float(occ.mean()), 3))


opaque = [o for o in CHUNK_OBJS if o.get('role') == 'hb_opaque'] + [o for o in NAMED_OUT if o.type == 'MESH'
                                                                       and o.data.materials and o.data.materials[0] == EXP_MAT['hb_opaque']]
terrain_chunks = [o for o in CHUNK_OBJS if o.get('role') == 'hb_terrain']
if '--no-ao' not in ARGV:
    bake_ao(opaque)
    # Subtle bare-terrain self-AO on hb_terrain chunks (hiding buildings/walls so terrain-splat.B owns
    # structural contact AO without double-darkening, while cliffs/karst crevices/quarry benches keep 3D AO)
    if terrain_chunks:
        for o in CHUNK_OBJS + NAMED_OUT:
            if o.type == 'MESH':
                o.hide_render = (o.get('role') != 'hb_terrain')
        bake_ao(terrain_chunks, distance=4.5, samples=32, strength=0.32)
        for o in CHUNK_OBJS + NAMED_OUT:
            o.hide_render = False


# ------------------------------------------------------------------ fixed-camera back-face cull (D1: yaw 45 / pitch 35, pan + zoom only)
# A face whose normal points away from the fixed view is never seen, except low waterfront overhangs
# (causeway arch vaults, pier undersides, wharf eaves) visible in the Phase 2 Y=0 planar mirror.
V_PITCH = 33.0        # v3 presets: heart 30, overview 38 (CULL_DOT keeps a wide margin either way)
V_CAM = Vector((math.sin(math.radians(45)) * math.cos(math.radians(V_PITCH)), -math.cos(math.radians(45)) * math.cos(math.radians(V_PITCH)),
                math.sin(math.radians(V_PITCH)))).normalized()
V_MIRROR = Vector((V_CAM.x, V_CAM.y, -V_CAM.z)).normalized()
CULL_DOT = -0.45


DROWNED_Z = -4.3      # Phase 1 true depth refraction exposes submerged stone/quay/cliff courses down to -4.3 m


def cull_hidden(o, drowned=False):
    if '--keep-backfaces' in ARGV or o.type != 'MESH':
        return 0
    bm = bmesh.new(); bm.from_mesh(o.data)
    bm.normal_update()
    mk_layer = bm.faces.layers.int.get('_mkeep')
    dead = []
    for f in bm.faces:
        if drowned and max(v.co.z for v in f.verts) < DROWNED_Z:
            dead.append(f)
            continue
        if f.normal.length > 0.5 and f.normal.dot(V_CAM) < CULL_DOT:
            # Keep over-water soffits/arches visible in Y=0 planar reflection without keeping buried box bottoms
            if mk_layer is not None and f[mk_layer] and f.normal.dot(V_MIRROR) >= CULL_DOT:
                continue
            dead.append(f)
    n = len(dead)
    bmesh.ops.delete(bm, geom=dead, context='FACES')
    if mk_layer is not None:
        bm.faces.layers.int.remove(mk_layer)
    bm.to_mesh(o.data); bm.free()
    if '_mkeep' in o.data.attributes:
        o.data.attributes.remove(o.data.attributes['_mkeep'])
    return n


culled = sum(cull_hidden(o, drowned=True) for o in CHUNK_OBJS) + sum(cull_hidden(o) for o in NAMED_OUT if o.name != 'tide_board')
print('CULLED faces', culled)

# ------------------------------------------------------------------ write island.glb
def tri_count_of(objs):
    n = 0
    for o in objs:
        if o.type == 'MESH':
            o.data.calc_loop_triangles(); n += len(o.data.loop_triangles)
    return n


def export_glb(objs, path):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.hide_render = False
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_apply=True,
                              export_vertex_color='NAME', export_vertex_color_name='Col', export_all_vertex_colors=False,
                              export_extras=True, export_yup=True, export_materials='EXPORT', export_normals=EXPORT_NORMALS,
                              export_image_format='NONE', export_texcoords=True, export_attributes=True)


island_objs = CHUNK_OBJS + NAMED_OUT
for o in island_objs:
    for ch in o.children:
        if ch not in island_objs:
            island_objs.append(ch)
raw = os.path.join(OUTD, 'island.raw.glb')
export_glb(island_objs, raw)
STATS = dict(island=dict(tris=tri_count_of(island_objs), meshes=sum(1 for o in island_objs if o.type == 'MESH'),
                         primitives={o.name: o.data.materials[0].name if o.type == 'MESH' and o.data.materials else None for o in island_objs},
                         per_mesh={o.name: tri_count_of([o]) for o in island_objs if o.type == 'MESH'}))

# ------------------------------------------------------------------ lighthouse.glb: P6 - the Pharos of Alexandria has its own builder
# (scripts/harbour/blender/pharos/export.py writes public/harbour/lighthouse.glb); the island never exports one any more.
# ------------------------------------------------------------------ meshopt (gltf-transform)
def meshopt(src, dst):
    subprocess.run(['node', os.path.join(ROOT, 'scripts/harbour/meshopt.mjs'), src, dst, 'high'],
                   check=True, timeout=600)


meshopt(raw, os.path.join(OUT_PUB, 'island.glb'))
for k, p in (('island', 'island.glb'),):
    STATS[k]['kb_raw'] = round(os.path.getsize(os.path.join(OUTD, p.replace('.glb', '.raw.glb'))) / 1024, 1)
    STATS[k]['kb'] = round(os.path.getsize(os.path.join(OUT_PUB, p)) / 1024, 1)

# ------------------------------------------------------------------ lights for layout.json (glTF coords)
gl3 = lambda v: [round(v[0], 2), round(v[2], 2), round(-v[1], 2)]
LIGHTS = []
for (nm, pts) in WINDOW_GROUPS:
    c = sum(pts, Vector()) / len(pts)
    LIGHTS.append(dict(kind='window', position=gl3(c), color='#FFAE57', building=nm, windows=len(pts)))
for (x, y, z, kind, col) in LAMP_LIGHTS:
    if kind == 'hearth':        # 08-T9: dim hinterland hearths (farm doors, the windmill, the sanctuary, wayside lamps)
        LIGHTS.append(dict(kind='hearth', position=gl3((x, y, z)), color=col or '#FF9A48'))
        continue
    LIGHTS.append(dict(kind='pierhead' if kind == 'pierhead' else 'lamp', position=gl3((x, y, z)), color=col or '#FFB15C'))
json.dump(LIGHTS, open(os.path.join(OUTD, 'window_lights.json'), 'w'))
STATS['lights'] = len(LIGHTS)
json.dump(STATS, open(os.path.join(OUTD, 'export-stats.json'), 'w'), indent=1)
print('EXPORT done', round(time.time() - t_exp, 1), 's', json.dumps({k: (v if not isinstance(v, dict) else {kk: vv for kk, vv in v.items() if kk in ('tris', 'kb', 'kb_raw', 'meshes')}) for k, v in STATS.items()}))
scene.render.engine = 'BLENDER_EEVEE'
for ob in scene.objects:
    ob.hide_render = False
for o in list(EXC.objects):
    o.hide_render = True
for _md in BEVELS_OFF:          # a key-art render in the same run keeps its bevels
    _md.show_viewport = True
