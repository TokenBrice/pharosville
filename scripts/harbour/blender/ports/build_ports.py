"""PharosVille 2.1 Wave 4 - the seven hero port monuments of the Middle Sea (public/harbour/ports/<slug>.glb + .gz).

    blender -b --factory-startup -P scripts/harbour/blender/ports/build_ports.py [-- --only tron,solana] [--no-ao]

One bespoke Mediterranean monument per outer chain island, each standing on the levelled ashlar plaza the archipelago
compiler authors for it (layout.archipelago.portMonuments, PortMonumentAnchorV3). The runtime (src/harbour/world/
port-monuments.ts) loads them lazily after the first fleet frame, so none of these bytes are first-frame bytes.

    tron         Carthage Cothon Gate            [22, 16]  28 m  twin battered red-tuff pylons, vaulted gallery bridge
    solana       Rhodes Mandraki Windmills       [26, 12]  24 m  three stone mills, rotating hubs windmill_sail_0..2
    base         Thera Caldera Citadel           [24, 18]  30 m  cascading Cycladic cubes, Prussian-blue ribbed tholos
    arbitrum     Canopus Signal Belvedere        [18, 16]  32 m  marble hall, double-eave octagonal belvedere, astrolabe
    bsc          Zakros Minoan Palace            [32, 16]  28 m  twin double-gabled stoa wings, tapering Minoan columns
    polygon      Samothrace Rose-Granite Obelisk [16, 16]  34 m  galley-prow plinth, 34 m obelisk, electrum pyramidion
    hyperliquid  Ortygia Basalt Observatory Drum [20, 18]  26 m  cantilevered basalt bastion, octagonal drum, bronze dome

Contract (checked by contract() before anything public is written, re-checked on the compressed GLB):
  - Blender x = right, y = BACK, z = up (civic kit axes); glTF +x right, +y up, +z FRONT (seaward, Blender -y).
  - origin (0, 0, 0) at the plaza centre, base flush on z = 0, every vertex inside |x| <= W/2, |y| <= D/2, the crest at
    the monument height (within 0.25 m, never above), <= 6,500 triangles, <= 85,000 B meshopt GLB.
  - nodes: monument_<slug> (root), <slug> (hb_opaque), <slug>_windows (hb_window) / <slug>_lamps (hb_emissive) where the
    monument has them; solana: EMPTY pivots windmill_sail_0..2 at x = -9, 0, +9 on the shaft axis (local +Z = seaward),
    each carrying its wheel mesh windmill_sail_<i>_wheel, so rotating the pivot's rotation.z spins the 8-spar wheel. The
    pivot is an empty on purpose: meshopt quantisation rewrites MESH node transforms, never an empty's.
  - materials (civic kit / Pharos v3 convention, swapped at runtime by WoodblockMaterials.apply(.., {legacyColors})):
      hb_opaque    COLOR_0 rgb = albedo (+ baked AO), a = pattern id / 16 (recoverPatternIds -> _wbpattern)
      hb_window    COLOR_0 r = lit, g = warmth, b = window kind (1 plain opening)
      hb_emissive  warm lamp glass (the "lamp" name puts it on the <= 25 % lantern rung, Law 4)
  - One Scarlet: every hb_opaque / hb_emissive COLOR_0 corner (after the AO bake), every palette entry and every material
    base colour passes !isAlarmScarlet() (src/harbour/world/woodblock-palette.ts ALARM_SCARLET_BAND).
Pipeline: Blender glTF export (outputs/harbour/ports/<slug>.raw.glb) -> scripts/harbour/meshopt.mjs (the repo's locked
EXT_meshopt_compression encoder, gltfpack-equivalent) -> gltf-validator (0 errors) -> gzip -9 -n sibling.
"""
import sys, os, math, json, random, subprocess, struct
sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..', '..', '..'))
sys.path.insert(0, os.path.join(HERE, '..', 'hulls'))
sys.path.insert(0, os.path.join(HERE, '..', 'pharos'))
import bpy
from mathutils import Vector
from hb_lib import MB, PT, lin, box2, rod, to_object, empty, descendants, tri_count, reset_scene, material

ARGV = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
ONLY = None
if '--only' in ARGV:
    ONLY = set(ARGV[ARGV.index('--only') + 1].split(','))
NO_AO = '--no-ao' in ARGV
RAW = os.path.join(ROOT, 'outputs', 'harbour', 'ports')
PUB = os.path.join(ROOT, 'public', 'harbour', 'ports')
TRI_CEILING = 6500
BYTE_CEILING = 85000
TAU = 2 * math.pi
UP = Vector((0, 0, 1))

SPEC = {   # slug: (chain, archetype, [W, D], height)
    'tron': ('Tron', 'carthage-cothon', (22, 16), 28.0),
    'solana': ('Solana', 'rhodes-mandraki', (26, 12), 24.0),
    'base': ('Base', 'thera-caldera', (24, 18), 30.0),
    'arbitrum': ('Arbitrum', 'canopus-canal', (18, 16), 32.0),
    'bsc': ('BSC', 'zakros-minoan', (32, 16), 28.0),
    'polygon': ('Polygon', 'samothrace-obelisk', (16, 16), 34.0),
    'hyperliquid': ('Hyperliquid L1', 'ortygia-bastion', (20, 18), 26.0),
}
NEED = {   # extra named meshes (suffix: material) each monument must carry
    'tron': {'_lamps': 'hb_emissive'}, 'solana': {}, 'base': {'_windows': 'hb_window'},
    'arbitrum': {'_windows': 'hb_window'}, 'bsc': {'_windows': 'hb_window'}, 'polygon': {'_lamps': 'hb_emissive'},
    'hyperliquid': {'_windows': 'hb_window'},
}
MILL_X = (-9.0, 0.0, 9.0)

HEX = {
    # shared limestone ladder, slate, Bengara, cedar, metals
    'lime_lit': '#F2E5C6', 'lime': '#E4D6B6', 'lime_mid': '#D4C5A3', 'lime_shade': '#C4B391', 'ashlar_dark': '#968A74',
    'slate': '#2A4A52', 'slate_dark': '#1E3238', 'eave_trim': '#FFE7AB',
    'bengara': '#8C4A36', 'bengara_dark': '#6A3628', 'cedar': '#564133', 'cedar_dark': '#3E2F25', 'timber': '#7A5A3E',
    'bronze': '#8A6234', 'bronze_dark': '#4A3826', 'gilt': '#D9AB4A', 'void': '#2A2724', 'shade': '#4A443C',
    # tron: Carthaginian red tuff
    'tuff': '#9E6B58', 'tuff_dark': '#7D4D3F',
    # solana: Rhodian honey sandstone, slate/cedar roofs, violet-teal & kinari jibs
    'sandstone': '#D9BE8C', 'sandstone_dark': '#B89E70', 'roof_slate': '#3A4450', 'sail_teal': '#4B7A8A',
    'sail_kinari': '#F4E8CA',
    # base: Cycladic whitewash & Prussian blue
    'white': '#F0EBE0', 'white_shade': '#D8D2C6', 'prussian': '#224D73', 'prussian_rib': '#2F6490',
    # arbitrum: pale-grey marble
    'marble': '#D6D0C6', 'marble_lit': '#E6E1D8',
    # bsc: golden-ochre ashlar, Minoan red-ochre columns (outside One Scarlet), dark capitals
    'ochre': '#D4B06A', 'ochre_dark': '#B08A48', 'minoan': '#96523A', 'minoan_cap': '#3B302A',
    # polygon: violet-grey polygonal masonry, rose granite, electrum
    'violet': '#7A7888', 'violet_dark': '#646274', 'rose': '#A6887C', 'rose_dark': '#8F7168', 'electrum': '#D9B45A',
    # hyperliquid: obsidian basalt, pale limestone, jade verdigris
    'basalt': '#2E3740', 'basalt_lit': '#3E4954', 'hl_lime': '#E4DAC6', 'jade': '#467C74', 'jade_dark': '#36615A',
    # hb_emissive lamp glass (warm amber, never scarlet)
    'lamp': '#FFC27A',
}
C = {k: lin(v) for k, v in HEX.items()}


# ------------------------------------------------------------------ One Scarlet (woodblock-palette.ts isAlarmScarlet)
def hex_hsl(h):
    h = h.lstrip('#')
    r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    mx, mn = max(r, g, b), min(r, g, b)
    l, d = (mx + mn) / 2, mx - mn
    if d < 1e-6:
        return 0.0, 0.0, l, 0.0
    s = d / (1 - abs(2 * l - 1))
    hh = ((g - b) / d) % 6 if mx == r else (b - r) / d + 2 if mx == g else (r - g) / d + 4
    return (hh * 60 + 360) % 360, s, l, d


def is_alarm_scarlet(h):
    hd, s, l, d = hex_hsl(h)
    return (hd >= 350 or hd <= 30) and s >= 0.55 and d >= 0.30 and l <= 0.68


def srgb_hex(c):
    out = []
    for x in c[:3]:
        x = max(0.0, min(1.0, x))
        s = x * 12.92 if x <= 0.0031308 else 1.055 * x ** (1 / 2.4) - 0.055
        out.append(int(round(max(0.0, min(1.0, s)) * 255)))
    return '#' + ''.join(f'{v:02X}' for v in out)


def palette_check(objs):
    """Every COLOR_0 corner of every colour-bearing mesh (hb_window's COLOR_0 is a lit/warmth/kind encoding) and every
    material base colour, linear -> 8-bit sRGB hex -> isAlarmScarlet(). Returns the number of corners checked."""
    import numpy as np
    bad, n = [], 0
    for k, v in HEX.items():
        if is_alarm_scarlet(v):
            bad.append(f'palette {k} {v}')
    for o in objs:
        if o.type != 'MESH':
            continue
        for m in o.data.materials:
            bc = None
            if m.use_nodes and m.node_tree and m.node_tree.nodes.get('Principled BSDF'):
                bc = tuple(m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value)
            for c in (tuple(m.diffuse_color), bc):
                if c is not None and is_alarm_scarlet(srgb_hex(c)):
                    bad.append(f'material {m.name} {srgb_hex(c)}')
        if o.data.materials[0].name == 'hb_window':
            continue
        col = o.data.color_attributes['Col']
        c = np.zeros(len(col.data) * 4, np.float32)
        col.data.foreach_get('color', c)
        seen = {srgb_hex(tuple(x)) for x in c.reshape(-1, 4)[:, :3].astype(np.float64)}
        n += len(col.data)
        for hx in seen:
            if is_alarm_scarlet(hx):
                bad.append(f'{o.name} corner {hx}')
    assert not bad, 'alarm scarlet in decorative colours: ' + '; '.join(bad[:12])
    return n


# ------------------------------------------------------------------ geometry helpers (Blender metres, front = -y)
def newell(pts):
    n = Vector()
    for i, a in enumerate(pts):
        b = pts[(i + 1) % len(pts)]
        n.x += (a.y - b.y) * (a.z + b.z); n.y += (a.z - b.z) * (a.x + b.x); n.z += (a.x - b.x) * (a.y + b.y)
    return n


def poly(S, pts, col, pat=PT['plain'], out=None, jitter=0.03):
    """One face through pts; with `out` the winding is flipped so its normal faces that way."""
    pts = [Vector(p) for p in pts]
    if out is not None and newell(pts).dot(Vector(out)) < 0:
        pts = pts[::-1]
    S.face([S.vert(p) for p in pts], col, pat, jitter=jitter)


def box(S, x0, y0, z0, x1, y1, z1, col, pat=PT['plain'], skip=('-z',)):
    box2(S, x0, y0, z0, x1, y1, z1, col, pat, skip=skip)


def frustum(S, c0, c1, z0, z1, h0, h1, col, pat=PT['plain'], top=True):
    """Rectangular frustum (a battered pylon / bastion): bottom centre c0 half (hx, hy) h0 at z0 -> c1, h1 at z1."""
    sg = ((-1, -1), (1, -1), (1, 1), (-1, 1))
    A = [S.vert((c0[0] + sx * h0[0], c0[1] + sy * h0[1], z0)) for sx, sy in sg]
    B = [S.vert((c1[0] + sx * h1[0], c1[1] + sy * h1[1], z1)) for sx, sy in sg]
    for k in range(4):
        k2 = (k + 1) % 4
        S.face((A[k], A[k2], B[k2], B[k]), col, pat)
    if top:
        S.face(B, col, pat)


def ring_pts(n, cx, cy, z, a, lift=0.0, ext=0.0, mids=False):
    """n-gon by apothem a with one flat face toward -y; corners (lifted / extended) and optionally the face mids."""
    kc, rot = 1.0 / math.cos(math.pi / n), -math.pi / 2 + math.pi / n
    out = []
    for i in range(n):
        ang = rot + TAU * i / n
        r = a * kc + ext
        out.append(Vector((cx + r * math.cos(ang), cy + r * math.sin(ang), z + lift)))
        if mids:
            am = ang + math.pi / n
            out.append(Vector((cx + a * math.cos(am), cy + a * math.sin(am), z)))
    return out


def strip(S, A, B, col, pat=PT['plain'], smooth=False, closed=True):
    """Quads between two equal rings (A lower / inner start, B upper): outward for A below B (see ngon)."""
    ia, ib = [S.vert(p) for p in A], [S.vert(p) for p in B]
    n = len(A)
    for k in range(n if closed else n - 1):
        k2 = (k + 1) % n
        S.face((ia[k], ia[k2], ib[k2], ib[k]), col, pat, smooth=smooth)


def ngon(S, n, cx, cy, z0, z1, a0, a1, col, pat=PT['plain'], top=True, bot=False, smooth=False):
    A, B = ring_pts(n, cx, cy, z0, a0), ring_pts(n, cx, cy, z1, a1)
    strip(S, A, B, col, pat, smooth)
    if top:
        S.face([S.vert(p) for p in B], col, pat)
    if bot:
        S.face([S.vert(p) for p in A[::-1]], col, pat)


def lathe(S, n, cx, cy, prof, col, pat=PT['plain'], smooth=True, cols=None):
    """Surface of revolution, prof = [(apothem, z)] bottom -> top; a zero apothem closes to the axis."""
    rings = []
    for a, z in prof:
        rings.append([Vector((cx, cy, z))] * n if a < 1e-4 else ring_pts(n, cx, cy, z, a))
    for i in range(len(rings) - 1):
        A, B = rings[i], rings[i + 1]
        ia = [S.vert(p) for p in A]
        ib = [S.vert(p) for p in B]
        for k in range(n):
            k2 = (k + 1) % n
            S.face((ia[k], ia[k2], ib[k2], ib[k]), cols[i] if cols else col, pat, smooth=smooth)
    return rings


def eave(S, n, cx, cy, z_in, a_in, z_out, a_out, lift, ext, thick, z_sof, a_sof, col=None, fascia=None, trim=True):
    """Dark-slate setback eave: pitched skirt from the wall (a_in, z_in) down to an upturned fascia whose corners sweep
    up by `lift` and out by `ext`, a fascia (warm #FFE7AB ridge trim on top), and a flat soffit back to a_sof."""
    col = col or C['slate']
    fascia = fascia or C['slate_dark']
    inner = ring_pts(n, cx, cy, z_in, a_in, mids=True)
    o_top = ring_pts(n, cx, cy, z_out, a_out, lift, ext, mids=True)
    o_mid = ring_pts(n, cx, cy, z_out - thick * 0.4, a_out, lift, ext, mids=True)
    o_bot = ring_pts(n, cx, cy, z_out - thick, a_out, lift, ext, mids=True)
    sof = ring_pts(n, cx, cy, z_sof, a_sof, mids=True)
    strip(S, o_top, inner, col, PT['slate'])
    strip(S, o_mid, o_top, C['eave_trim'] if trim else fascia, PT['plain'])
    strip(S, o_bot, o_mid, fascia, PT['plain'])
    strip(S, sof, o_bot, fascia, PT['plain'])


def gable(S, x0, x1, y0, y1, z0, h, col, end_col=None, pat=PT['tiles']):
    """Pitched roof along x: slopes front (-y) / back, ridge at the y middle, gable ends in end_col."""
    ym = (y0 + y1) / 2
    poly(S, [(x0, y0, z0), (x1, y0, z0), (x1, ym, z0 + h), (x0, ym, z0 + h)], col, pat, out=(0, -1, 1))
    poly(S, [(x1, y1, z0), (x0, y1, z0), (x0, ym, z0 + h), (x1, ym, z0 + h)], col, pat, out=(0, 1, 1))
    e = end_col or col
    poly(S, [(x0, y1, z0), (x0, y0, z0), (x0, ym, z0 + h)], e, PT['ashlar'], out=(-1, 0, 0))
    poly(S, [(x1, y0, z0), (x1, y1, z0), (x1, ym, z0 + h)], e, PT['ashlar'], out=(1, 0, 0))


def pyramid(S, cx, cy, z0, z1, hx, hy, col, pat=PT['plain']):
    pts = [Vector((cx + sx * hx, cy + sy * hy, z0)) for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    apex = Vector((cx, cy, z1))
    for k in range(4):
        a, b = pts[k], pts[(k + 1) % 4]
        poly(S, [a, b, apex], col, pat, out=((a + b) / 2 - Vector((cx, cy, (z0 + z1) / 2))))


def lean_box(S, b, t, hw, hd, col, pat=PT['plain']):
    """A box whose bottom (centre b) and top (centre t) are offset: a pilaster on a battered face."""
    frustum(S, b[:2], t[:2], b[2], t[2], (hw, hd), (hw, hd), col, pat)


def merlons(S, x0, x1, y0, y1, z, h, n, col, pat=PT['ashlar'], axis='x'):
    """n merlons along a parapet edge (axis x: spread over x0..x1 at depth y0..y1)."""
    span = (x1 - x0) if axis == 'x' else (y1 - y0)
    w = span / (2 * n - 1)
    for i in range(n):
        if axis == 'x':
            box(S, x0 + 2 * i * w, y0, z, x0 + (2 * i + 1) * w, y1, z + h, col, pat)
        else:
            box(S, x0, y0 + 2 * i * w, z, x1, y0 + (2 * i + 1) * w, z + h, col, pat)


def parapet(S, cx, cy, hx, hy, z, base_h, merlon_h, col, t=0.45, nx=5, ny=4):
    """A crenellated rectangular parapet: a base course and merlons along the four edges."""
    x0, x1, y0, y1 = cx - hx, cx + hx, cy - hy, cy + hy
    for a, b, c, d in ((x0, y0, x1, y0 + t), (x0, y1 - t, x1, y1), (x0, y0 + t, x0 + t, y1 - t), (x1 - t, y0 + t, x1, y1 - t)):
        box(S, a, b, z, c, d, z + base_h, col, PT['ashlar'])
    merlons(S, x0, x1, y0, y0 + t, z + base_h, merlon_h, nx, col)
    merlons(S, x0, x1, y1 - t, y1, z + base_h, merlon_h, nx, col)
    merlons(S, x0, x0 + t, y0 + t, y1 - t, z + base_h, merlon_h, ny, col, axis='y')
    merlons(S, x1 - t, x1, y0 + t, y1 - t, z + base_h, merlon_h, ny, col, axis='y')


def opening(M, c, n, hw, hh, peak=0.0, col=None, kind='pane', lit=0.7, warm=0.6, pat=PT['plain']):
    """An opening on a wall plane at c (centre) facing n: a hb_window pane (kind 'pane', COLOR_0 = lit, warm, 1 plain)
    or an opaque panel (door, shutter, dark void). peak > 0 gives it an arched / pointed head."""
    n = Vector(n).normalized()
    t = UP.cross(n).normalized()
    c = Vector(c)
    pts = [c - t * hw - UP * hh, c + t * hw - UP * hh, c + t * hw + UP * hh]
    if peak > 0:
        pts += [c + t * hw * 0.55 + UP * (hh + peak * 0.8), c + UP * (hh + peak), c - t * hw * 0.55 + UP * (hh + peak * 0.8)]
    pts.append(c - t * hw + UP * hh)
    if kind == 'pane':
        M.face([M.vert(p) for p in pts], (lit, warm, 1.0), 0, jitter=0.0)
    else:
        poly(M, pts, col, pat, out=n)


def window(k, c, n, hw, hh, peak=0.0, sill=True, shutters=None, lit=None, frame=None):
    """A recessed-looking window: a warm hb_window pane just proud of the wall, a stone sill, optional shutter leaves."""
    n = Vector(n).normalized()
    t = UP.cross(n).normalized()
    c = Vector(c)
    lit = (0.55 + 0.4 * k.rng.random()) if lit is None else lit
    opening(k.W, c + n * 0.05, n, hw, hh, peak, lit=lit, warm=0.45 + 0.45 * k.rng.random())
    fc = frame or C['lime_lit']
    if sill:
        s0 = c - UP * (hh + 0.14) - t * (hw + 0.18)
        s1 = c - UP * hh + t * (hw + 0.18) + n * 0.22
        _obox(k.S, s0, s1, t, n, fc)
    if shutters is not None:
        for sgn in (-1, 1):
            sc = c + t * sgn * (hw + 0.32) + n * 0.07
            opening(k.S, sc, n, 0.28, hh, 0, col=shutters, kind='panel', pat=PT['boards'])


def _obox(S, p0, p1, t, n, col, pat=PT['plain']):
    """Axis box spanning p0..p1 in the (t, n, up) frame (t, n horizontal)."""
    d = p1 - p0
    a, b, h = d.dot(t), d.dot(n), d.z
    o = p0
    q = [o, o + t * a, o + t * a + n * b, o + n * b]
    lo = [Vector(p) for p in q]
    hi = [p + UP * h for p in q]
    cen = o + (t * a + n * b + UP * h) / 2
    faces = [lo[::-1], hi] + [[lo[i], lo[(i + 1) % 4], hi[(i + 1) % 4], hi[i]] for i in range(4)]
    for f in faces:
        fc = sum(f, Vector()) / len(f)
        poly(S, f, col, pat, out=fc - cen)


def column(S, x, y, z0, z1, a0, a1, col, cap=None, base=None, n=8, smooth=True):
    """A column: square plinth, n-gon shaft (apothem a0 -> a1: a1 > a0 is the Minoan downward taper), capital."""
    cap = cap or col
    base = base or cap
    bw = max(a0, a1) * 1.45
    box(S, x - bw, y - bw, z0, x + bw, y + bw, z0 + 0.28, base, PT['plain'])
    ngon(S, n, x, y, z0 + 0.28, z1 - 0.42, a0, a1, col, PT['plain'], top=False, smooth=smooth)
    ngon(S, n, x, y, z1 - 0.42, z1 - 0.2, a1, a1 * 1.45, cap, PT['plain'], top=False)
    cw = a1 * 1.6
    box(S, x - cw, y - cw, z1 - 0.2, x + cw, y + cw, z1, cap, PT['plain'])


def lantern(k, x, y, z, s=0.32, wall=None):
    """A sheltered bronze lantern: hood and base in bronze, warm glass on hb_emissive (<slug>_lamps), an optional
    bracket arm back to the wall point `wall`."""
    S, E = k.S, k.E
    box(S, x - s * 1.25, y - s * 1.25, z + s * 1.1, x + s * 1.25, y + s * 1.25, z + s * 1.45, C['bronze'], PT['metal'], skip=())
    box(S, x - s, y - s, z - s * 1.4, x + s, y + s, z - s * 1.1, C['bronze_dark'], PT['metal'], skip=())
    box(E, x - s * 0.8, y - s * 0.8, z - s * 1.1, x + s * 0.8, y + s * 0.8, z + s * 1.1, C['lamp'], PT['plain'], skip=())
    if wall is not None:
        rod(S, wall, (x, y, z + s * 1.45), 0.07, C['bronze_dark'], 4, pat=PT['metal'], smooth=False)


class Kit:
    def __init__(s, seed):
        s.S, s.W, s.E = MB(seed), MB(seed + 1), MB(seed + 2)
        s.rng = random.Random(seed)
        s.sails = []   # [(pivot name, hub world position, MB)]


# ------------------------------------------------------------------ 1. tron: Carthage Cothon Gate [22, 16] 28 m
def build_tron(k):
    S = k.S
    box(S, -11, -8, 0, 11, 8, 0.5, C['lime_mid'], PT['ashlar'])
    box(S, -10.4, -7.4, 0.5, 10.4, 7.4, 1.0, C['lime'], PT['ashlar'])
    Z0, Z1, H0, H1 = 1.0, 23.0, (3.9, 4.8), (3.2, 4.1)
    half = lambda z: tuple(a + (b - a) * (z - Z0) / (Z1 - Z0) for a, b in zip(H0, H1))
    for sx in (-1, 1):
        cx = sx * 6.6
        bands = ((1.0, 7.6, 'tuff_dark'), (7.6, 15.4, 'tuff'), (15.4, 23.0, 'tuff'))
        for z0, z1, c in bands:
            frustum(S, (cx, 0), (cx, 0), z0, z1, half(z0), half(z1), C[c], PT['ashlar'], top=(z1 == Z1))
        for zc in (7.6, 15.4):   # proud limestone string courses
            hz = half(zc)
            frustum(S, (cx, 0), (cx, 0), zc - 0.2, zc + 0.25, (hz[0] + 0.18, hz[1] + 0.18), (hz[0] + 0.16, hz[1] + 0.16),
                    C['lime_lit'], PT['plain'])
        # fluted limestone pilasters on the battered sea face and the inner (gate) face
        for u in (-2.2, 0.0, 2.2):
            yb, yt = -half(1.0)[1] - 0.2, -half(22.6)[1] - 0.2
            lean_box(S, (cx + u, yb, 1.0), (cx + u, yt, 22.6), 0.36, 0.26, C['lime'], PT['ashlar'])
        # cavetto cornice, Bengara crenellated parapet, bronze galley-prow finial
        frustum(S, (cx, 0), (cx, 0), 23.0, 24.0, H1, (H1[0] + 0.55, H1[1] + 0.55), C['lime_lit'], PT['plain'])
        parapet(S, cx, 0, H1[0] + 0.4, H1[1] + 0.4, 24.0, 0.55, 0.9, C['bengara'], nx=4, ny=5)
        box(S, cx - 0.9, -1.6, 24.0, cx + 0.9, 1.6, 25.3, C['lime_shade'], PT['ashlar'])
        pts = [(cx, 1.3, 25.3), (cx, 0.2, 25.55), (cx, -0.9, 26.0), (cx, -1.55, 26.7), (cx, -1.6, 27.3), (cx, -1.6, 28.0)]
        for i in range(len(pts) - 1):
            r0 = 0.42 - 0.06 * i
            rod(S, pts[i], pts[i + 1], r0, C['bronze'], 6, r2=r0 - 0.06, cap=(i == len(pts) - 2), pat=PT['metal'])
        rod(S, (cx, -0.4, 25.3), (cx, -1.25, 25.0), 0.22, C['bronze_dark'], 5, r2=0.08, cap=True, pat=PT['metal'])
    # vaulted gallery bridge spanning the gate (spring 12.5 m, crown 15.5 m) with an upper arcade
    R, ZS, ZB, Y = 3.0, 12.5, 15.5, 3.6
    arch = [Vector((R * math.cos(math.pi * i / 10), 0, ZS + R * math.sin(math.pi * i / 10))) for i in range(11)]
    for sy in (-1, 1):
        y = sy * Y
        for i in range(10):
            a, b = arch[i] + Vector((0, y, 0)), arch[i + 1] + Vector((0, y, 0))
            poly(S, [a, b, Vector((b.x, y, ZB)), Vector((a.x, y, ZB))], C['lime'], PT['ashlar'], out=(0, sy, 0))
        for xs in (-1, 1):
            poly(S, [(xs * R, y, ZS), (xs * 3.7, y, ZS), (xs * 3.7, y, ZB), (xs * R, y, ZB)], C['lime'], PT['ashlar'],
                 out=(0, sy, 0))
    for i in range(10):   # the vault soffit
        a, b = arch[i], arch[i + 1]
        poly(S, [a + Vector((0, -Y, 0)), b + Vector((0, -Y, 0)), b + Vector((0, Y, 0)), a + Vector((0, Y, 0))],
             C['lime_shade'], PT['ashlar'], out=-(a + b) / 2 + Vector((0, 0, ZS)))
    box(S, -3.7, -Y, ZB, 3.7, Y, 20.0, C['lime'], PT['ashlar'], skip=('-z',))
    for sy in (-1, 1):   # arcade: three arched openings each side, piers between
        for u in (-2.2, 0.0, 2.2):
            opening(S, (u, sy * (Y + 0.04), 17.3), (0, sy, 0), 0.62, 1.1, 0.6, col=C['void'], kind='panel')
            y0, y1 = (Y, Y + 0.25) if sy > 0 else (-Y - 0.25, -Y)
            box(S, u - 0.9, y0, 15.95, u + 0.9, y1, 16.2, C['lime_lit'], skip=())
    box(S, -3.9, -Y - 0.3, 20.0, 3.9, Y + 0.3, 20.4, C['lime_lit'], PT['plain'], skip=())
    parapet(S, 0, 0, 3.6, Y + 0.1, 20.4, 0.5, 0.8, C['bengara'], t=0.4, nx=5, ny=5)
    # the gate leaves (studded cedar) under the vault, both faces
    gate = [Vector((-2.7, 0, 1.0)), Vector((2.7, 0, 1.0))] + \
           [Vector((2.7 * math.cos(math.pi * i / 8), 0, 12.3 + 2.7 * math.sin(math.pi * i / 8))) for i in range(9)]
    poly(S, gate, C['cedar'], PT['boards'], out=(0, -1, 0))
    poly(S, [p + Vector((0, 0.08, 0)) for p in gate], C['cedar_dark'], PT['boards'], out=(0, 1, 0))
    for z in (4.0, 8.0):
        box(S, -2.75, -0.18, z, 2.75, 0.0, z + 0.3, C['bronze'], PT['metal'], skip=())
    # sheltered warm amber gate lanterns: at the gate jambs and under the gallery
    for sx in (-1, 1):
        lantern(k, sx * 3.25, -5.45, 7.0, 0.32, wall=(sx * 3.25, -4.6, 7.9))
        lantern(k, sx * 1.6, -2.6, 13.2, 0.26, wall=(sx * 1.6, -2.6, 15.1))


# ------------------------------------------------------------------ 2. solana: Rhodes Mandraki Windmills [26, 12] 24 m
SAIL_R = 3.8


def build_solana(k):
    S = k.S
    box(S, -13, -6, 0, 13, 6, 1.2, C['sandstone_dark'], PT['ashlar'])
    box(S, -12.4, -5.4, 1.2, 12.4, 5.4, 2.4, C['sandstone'], PT['ashlar'])
    box(S, -12.5, -5.5, 2.4, 12.5, -4.9, 2.62, C['lime_lit'], PT['plain'])
    for i, (mx, top, cone, fin) in enumerate(((-9.0, 14.6, 18.4, 19.0), (0.0, 19.2, 23.4, 24.0), (9.0, 14.6, 18.4, 19.0))):
        my, n = 1.2, 16
        a = lambda z: 3.0 + (2.6 - 3.0) * (z - 2.4) / (top - 2.4)
        ngon(S, n, mx, my, 2.4, (2.4 + top) / 2, 3.0, a((2.4 + top) / 2), C['sandstone'], PT['ashlar'], top=False, smooth=True)
        ngon(S, n, mx, my, (2.4 + top) / 2, top, a((2.4 + top) / 2), 2.6, C['sandstone'], PT['ashlar'], top=False, smooth=True)
        zm = (2.4 + top) / 2
        ngon(S, n, mx, my, zm - 0.15, zm + 0.2, a(zm) + 0.14, a(zm) + 0.12, C['lime_lit'], top=True)
        ngon(S, n, mx, my, top, top + 0.35, 2.85, 2.85, C['lime_lit'], top=True)
        lathe(S, n, mx, my, [(2.98, top + 0.35), (2.2, top + 0.35 + (cone - top) * 0.38), (1.1, cone - 0.9), (0.0, cone)],
              C['roof_slate'], PT['slate'], smooth=True)
        rod(S, (mx, my, cone - 0.4), (mx, my, fin), 0.13, C['cedar'], 6, cap=True, smooth=False)
        # door and small deep windows (dark openings) on the sea face, one each side
        opening(S, (mx, my - a(3.8) - 0.06, 3.8), (0, -1, 0), 0.6, 1.3, 0.5, col=C['cedar_dark'], kind='panel', pat=PT['boards'])
        for zw in ((top + 2.4) * 0.48, top - 3.2):
            opening(S, (mx, my - a(zw) - 0.06, zw), (0, -1, 0), 0.32, 0.45, 0.25, col=C['void'], kind='panel')
        for sx in (-1, 1):
            opening(S, (mx + sx * (a(8.0) + 0.06), my, 8.0), (sx, 0, 0), 0.3, 0.45, 0.25, col=C['void'], kind='panel')
        # the horizontal timber shaft out of the cap, toward the sea (+Z glTF = Blender -y)
        hz = top - 1.3
        hy = my - a(hz) - 0.95
        rod(S, (mx, my - 0.5, hz), (mx, hy + 0.32, hz), 0.22, C['timber'], 6, cap=True, smooth=False)
        ngon(S, 8, mx, my - a(hz) - 0.25, hz - 0.55, hz + 0.55, 0.35, 0.35, C['cedar'], top=True)   # shaft bearing
        k.sails.append((f'windmill_sail_{i}', Vector((mx, hy, hz)), i))
    # twin harbour stone columns on the outer sea corners, a gilt finial each
    for sx in (-1, 1):
        x, y = sx * 12.0, -4.6
        box(S, x - 0.78, y - 0.78, 2.4, x + 0.78, y + 0.78, 3.0, C['lime_mid'], PT['ashlar'])
        column(S, x, y, 3.0, 11.4, 0.48, 0.4, C['lime'], cap=C['lime_lit'])
        ngon(S, 8, x, y, 11.4, 11.8, 0.5, 0.36, C['bronze'], PT['metal'])
        lathe(S, 8, x, y, [(0.0, 11.8), (0.32, 12.05), (0.3, 12.35), (0.0, 12.6)], C['gilt'], PT['metal'])


def build_wheel(i, hub):
    """The rotating hub: a bronze-banded cedar boss on the shaft axis, eight timber spars, a rope rim and eight billowed
    triangular jib sails (violet-teal / kinari alternating), double-sided. Everything stays within SAIL_R + 0.1 of the
    hub, so the wheel never leaves the plaza at any angle."""
    M = MB(900 + i)
    x, y, z = hub
    rod(M, (x, y + 0.3, z), (x, y - 0.35, z), 0.42, C['cedar'], 8, cap=True, smooth=False)
    rod(M, (x, y - 0.35, z), (x, y - 0.6, z), 0.26, C['bronze'], 8, cap=True, smooth=False, pat=PT['metal'])
    tips = []
    s0 = len(M.f)
    for j in range(8):
        ang = math.pi / 8 + TAU * j / 8
        d = Vector((math.cos(ang), 0, math.sin(ang)))
        rod(M, Vector((x, y - 0.05, z)) + d * 0.35, Vector((x, y - 0.05, z)) + d * SAIL_R, 0.08, C['timber'], 4,
            r2=0.05, smooth=False, jitter=0.0)
        tips.append(Vector((x, y - 0.05, z)) + d * SAIL_R)
    for j in range(8):
        a, b = tips[j], tips[(j + 1) % 8]
        rod(M, a, b, 0.03, C['cedar_dark'], 3, smooth=False)
    s0 = len(M.f)
    for j in range(8):
        ang = math.pi / 8 + TAU * j / 8
        d = Vector((math.cos(ang), 0, math.sin(ang)))
        e = Vector((math.cos(ang + 0.36), 0, math.sin(ang + 0.36)))
        c0 = Vector((x, y - 0.12, z))
        p0, p1, p2 = c0 + d * 0.7, c0 + d * (SAIL_R - 0.08), c0 + e * (SAIL_R * 0.62)
        m = (p0 + p1 + p2) / 3 + Vector((0, -0.32, 0))
        col = C['sail_teal'] if j % 2 == 0 else C['sail_kinari']
        for a, b in ((p0, p1), (p1, p2), (p2, p0)):
            poly(M, [a, b, m], col, PT['plain'], out=(0, -1, 0), jitter=0.02)
    M.backface(s0, dark=0.86)
    return M


# ------------------------------------------------------------------ 3. base: Thera Caldera Citadel [24, 18] 30 m
def cube(k, x0, y0, x1, y1, z1, rows=(), doors=(), shutters=True, loggia=False, z0=0.0):
    """A whitewashed Cycladic cube with a coping slab, Prussian-blue shuttered windows on its sea face (rows of z),
    doors (x, z0) and optionally a three-bay arched loggia."""
    S = k.S
    box(S, x0, y0, z0, x1, y1, z1, C['white'], PT['render'])
    box(S, x0 - 0.12, y0 - 0.12, z1, x1 + 0.12, y1 + 0.12, z1 + 0.28, C['white_shade'], PT['render'], skip=())
    w = x1 - x0
    for zr in rows:
        n = max(1, int(w // 2.6))
        for i in range(n):
            xc = x0 + w * (i + 0.5) / n
            window(k, (xc, y0, zr), (0, -1, 0), 0.42, 0.62, 0.0, shutters=C['prussian'] if shutters else None,
                   frame=C['white_shade'])
    for xd, zd in doors:
        opening(S, (xd, y0 - 0.06, zd + 1.15), (0, -1, 0), 0.62, 1.15, 0.55, col=C['prussian'], kind='panel', pat=PT['boards'])
        box(S, xd - 0.9, y0 - 0.25, zd + 2.95, xd + 0.9, y0, zd + 3.12, C['white_shade'], skip=())
    if loggia:
        zl = z1 - 2.4
        # the shade panel's only visible face is its sea (-y) face; its back (+y) lies on the cube's own wall
        box(S, x0 + 0.6, y0 - 0.02, zl - 1.5, x1 - 0.6, y0 + 0.0, zl + 1.6, C['shade'], skip=('+y', '-z'))
        for i in range(3):
            xc = x0 + 0.6 + (w - 1.2) * (i + 0.5) / 3
            opening(k.W, (xc, y0 - 0.06, zl - 0.2), (0, -1, 0), (w - 1.2) / 6 - 0.35, 1.0, 0.55, lit=0.5, warm=0.8)
        for i in range(4):
            xc = x0 + 0.6 + (w - 1.2) * i / 3
            box(S, xc - 0.22, y0 - 0.3, zl - 1.5, xc + 0.22, y0, zl + 1.6, C['white'], PT['render'])


def build_base(k):
    S = k.S
    box(S, -12, -9, 0, 12, -6.5, 2.0, C['white_shade'], PT['render'])
    box(S, -12, -9, 2.0, 12, -8.7, 2.7, C['white'], PT['render'])   # terrace balustrade
    cube(k, -11.5, -6.5, -4.5, -1.0, 7.0, rows=(5.4,), doors=((-8.0, 2.0),))
    cube(k, -4.5, -6.5, 3.0, -2.0, 5.5, loggia=True)
    cube(k, 3.0, -6.5, 11.5, -1.5, 8.0, rows=(6.0,), doors=((9.6, 2.0),))
    cube(k, -11.0, -1.0, -3.0, 4.0, 12.5, rows=(9.0, 11.0))
    cube(k, -3.0, -2.0, 5.5, 2.0, 11.0, rows=(7.6, 9.6))
    cube(k, 5.5, -1.5, 11.0, 4.5, 14.0, rows=(10.0, 12.4))
    cube(k, -9.0, 4.0, -2.5, 8.8, 17.0, rows=(14.0, 15.8))
    cube(k, -5.0, 0.2, 5.0, 8.8, 18.0, loggia=True)
    cube(k, 5.0, 4.5, 10.5, 8.8, 20.5, rows=(16.0, 18.6))
    # stepped exterior stair up the front of the east cube, with a whitewashed parapet
    for i in range(12):
        x0 = 3.9 + 0.55 * i
        box(S, x0, -7.7, 2.0, x0 + 0.55, -6.5, 2.0 + 0.5 * (i + 1), C['white_shade'], PT['render'], skip=('-z', '+x'))
    poly(S, [(3.9, -7.85, 2.0), (10.5, -7.85, 8.0), (10.5, -7.85, 8.9), (3.9, -7.85, 2.9)], C['white'], PT['render'], out=(0, -1, 0))
    poly(S, [(3.9, -7.7, 2.9), (10.5, -7.7, 8.9), (10.5, -7.85, 8.9), (3.9, -7.85, 2.9)], C['white_shade'], PT['render'], out=(0, 0, 1))
    # the Prussian-blue ribbed tholos on the summit cube
    cx, cy = 0.0, 4.6
    ngon(S, 16, cx, cy, 18.28, 18.7, 4.2, 4.1, C['white_shade'], PT['render'])
    ngon(S, 16, cx, cy, 18.7, 23.0, 3.6, 3.55, C['white'], PT['render'], top=False, smooth=True)
    for j in range(5):   # arched windows round the sea half of the drum, one on every other facet's centre
        ang = -math.pi / 2 + (j - 2) * 2 * TAU / 16   # ring_pts: facet centres at -pi/2 + k*TAU/16
        n = Vector((math.cos(ang), math.sin(ang), 0))
        window(k, Vector((cx, cy, 20.6)) + n * 3.55, n, 0.34, 0.8, 0.4, sill=False)
    ngon(S, 16, cx, cy, 22.55, 23.0, 3.66, 3.66, C['prussian'], PT['plain'])
    ngon(S, 16, cx, cy, 23.0, 23.4, 3.9, 3.95, C['white'], PT['render'])
    prof = [(3.75 * math.cos(t), 23.4 + 4.1 * math.sin(t)) for t in (0.0, 0.32, 0.64, 0.96, 1.25, 1.5)]
    prof[-1] = (0.62, prof[-1][1])
    lathe(S, 16, cx, cy, prof, C['prussian'], PT['plain'], smooth=True)
    for j in range(8):   # raised ribs
        ang = -math.pi / 2 + math.pi / 16 + TAU * j / 8
        d = Vector((math.cos(ang), math.sin(ang), 0))
        pts = [Vector((cx, cy, z)) + d * (a + 0.06) for a, z in prof]
        for i in range(len(pts) - 1):
            rod(S, pts[i], pts[i + 1], 0.09, C['prussian_rib'], 4, smooth=False)
    zt = prof[-1][1]
    ngon(S, 8, cx, cy, zt - 0.05, zt + 0.9, 0.62, 0.55, C['gilt'], PT['metal'], top=False)
    lathe(S, 8, cx, cy, [(0.72, zt + 0.9), (0.55, zt + 1.05), (0.0, zt + 1.6)], C['gilt'], PT['metal'])
    rod(S, (cx, cy, zt + 1.4), (cx, cy, 30.0), 0.08, C['gilt'], 6, cap=True, smooth=False, pat=PT['metal'])


# ------------------------------------------------------------------ 4. arbitrum: Canopus Signal Belvedere [18, 16] 32 m
def build_arbitrum(k):
    S = k.S
    box(S, -9, -8, 0, 9, 8, 0.8, C['marble'], PT['ashlar'])
    box(S, -8.4, -7.4, 0.8, 8.4, 7.4, 1.6, C['marble_lit'], PT['ashlar'])
    box(S, -7.8, -6.8, 1.6, 7.8, 6.8, 2.4, C['marble'], PT['ashlar'])
    box(S, -6.2, -3.6, 2.4, 6.2, 5.6, 9.0, C['marble'], PT['ashlar'])
    for i in range(6):
        column(S, -6.4 + 12.8 * i / 5, -5.6, 2.4, 9.0, 0.38, 0.32, C['marble_lit'], cap=C['marble'])
    for x in (-3.6, 3.6):
        window(k, (x, -3.6, 5.6), (0, -1, 0), 0.7, 1.4, 0.55, frame=C['marble_lit'])
    opening(S, (0, -3.66, 4.1), (0, -1, 0), 0.85, 1.7, 0.6, col=C['cedar'], kind='panel', pat=PT['boards'])
    for xs in (-1, 1):
        window(k, (xs * 6.2, 1.0, 5.6), (xs, 0, 0), 0.6, 1.3, 0.5, frame=C['marble_lit'])
    box(S, -7.0, -6.3, 9.0, 7.0, 6.2, 9.5, C['marble_lit'], PT['plain'], skip=())
    box(S, -7.05, -6.35, 9.5, 7.05, 6.25, 10.2, C['bengara'], PT['boards'])
    box(S, -7.3, -6.6, 10.2, 7.3, 6.5, 10.6, C['marble_lit'], PT['plain'], skip=())
    cx, cy = 0.0, 0.8
    ngon(S, 8, cx, cy, 10.6, 16.8, 4.4, 4.15, C['marble'], PT['ashlar'], top=False)
    ngon(S, 8, cx, cy, 16.8, 17.6, 4.26, 4.24, C['bengara'], PT['boards'], top=False)
    for j in range(8):   # lower lancets on the drum
        ang = -math.pi / 2 + TAU * j / 8
        n = Vector((math.cos(ang), math.sin(ang), 0))
        window(k, Vector((cx, cy, 13.4)) + n * 4.28, n, 0.45, 1.05, 0.45, frame=C['marble_lit'])
    ngon(S, 8, cx, cy, 17.6, 18.0, 4.45, 4.55, C['marble_lit'], PT['plain'])
    eave(S, 8, cx, cy, 19.6, 3.3, 18.5, 6.3, 0.9, 0.4, 0.38, 18.0, 4.5)
    ngon(S, 8, cx, cy, 18.0, 25.0, 3.3, 3.3, C['cedar'], PT['boards'], top=True)
    for j in range(8):   # the arched viewing gallery
        ang = -math.pi / 2 + TAU * j / 8
        n = Vector((math.cos(ang), math.sin(ang), 0))
        window(k, Vector((cx, cy, 22.0)) + n * 3.3, n, 0.82, 1.0, 0.55, sill=True, frame=C['marble_lit'])
    for p in ring_pts(8, cx, cy, 19.5, 3.3):
        rod(S, p, (p.x, p.y, 25.0), 0.2, C['marble_lit'], 4, smooth=False)
    eave(S, 8, cx, cy, 26.0, 1.6, 24.95, 4.6, 0.8, 0.35, 0.32, 24.6, 3.3)
    ngon(S, 8, cx, cy, 25.5, 27.6, 1.5, 1.45, C['marble_lit'], PT['plain'], top=False)
    ngon(S, 8, cx, cy, 26.9, 27.3, 1.54, 1.54, C['bengara'], PT['boards'], top=False)
    ngon(S, 8, cx, cy, 27.6, 27.9, 1.75, 1.75, C['marble'], PT['plain'])
    lathe(S, 8, cx, cy, [(1.3, 27.9), (0.0, 28.8)], C['gilt'], PT['metal'], smooth=False)
    rod(S, (cx, cy, 28.6), (cx, cy, 32.0), 0.12, C['gilt'], 6, cap=True, smooth=False, pat=PT['metal'])
    zc = 30.2   # the gilded astrolabe: two crossed rings and an orb
    for plane in ('x', 'y'):
        pts = []
        for j in range(12):
            t = TAU * j / 12
            off = Vector((math.cos(t) * 0.9, 0, math.sin(t) * 0.9)) if plane == 'x' else Vector((0, math.cos(t) * 0.9, math.sin(t) * 0.9))
            pts.append(Vector((cx, cy, zc)) + off)
        for j in range(12):
            rod(S, pts[j], pts[(j + 1) % 12], 0.05, C['gilt'], 3, smooth=False, pat=PT['metal'])
    lathe(S, 8, cx, cy, [(0.0, zc - 0.28), (0.26, zc - 0.12), (0.26, zc + 0.12), (0.0, zc + 0.28)], C['gilt'], PT['metal'])


# ------------------------------------------------------------------ 5. bsc: Zakros Minoan Palace [32, 16] 28 m
def horns(S, x, y, z, s=1.0, top=None):
    """Limestone horns of consecration: a block and two upswept horns (vertical tips; top = exact tip height)."""
    box(S, x - 0.6 * s, y - 0.22 * s, z, x + 0.6 * s, y + 0.22 * s, z + 0.35 * s, C['lime_lit'], PT['plain'], skip=())
    tz = z + 1.45 * s if top is None else top
    for sx in (-1, 1):
        a = Vector((x + sx * 0.38 * s, y, z + 0.35 * s))
        b = Vector((x + sx * 0.62 * s, y, z + 0.35 * s + (tz - z - 0.35 * s) * 0.55))
        c = Vector((b.x, y, tz))
        rod(S, a, b, 0.16 * s, C['lime_lit'], 5, r2=0.11 * s, smooth=False)
        rod(S, b, c, 0.11 * s, C['lime_lit'], 5, r2=0.04 * s, cap=True, smooth=False)


def minoan(S, x, y, z0, z1, s=1.0):
    column(S, x, y, z0, z1, 0.34 * s, 0.5 * s, C['minoan'], cap=C['minoan_cap'], base=C['ashlar_dark'])


def build_bsc(k):
    S = k.S
    box(S, -16, -8, 0, 16, 8, 1.0, C['ochre_dark'], PT['ashlar'])
    box(S, -15.3, -7.3, 1.0, 15.3, 7.3, 2.0, C['ochre'], PT['ashlar'])
    for sx in (-1, 1):
        xa, xb = sorted((sx * 5.2, sx * 15.0))
        box(S, xa, -0.5, 2.0, xb, 6.4, 10.2, C['ochre'], PT['ashlar'])
        box(S, xa + 0.3, -0.52, 2.0, xb - 0.3, -0.5, 9.0, C['shade'], PT['plain'], skip=('-z', '+y'))   # shaded loggia
        for i in range(4):
            xc = xa + (xb - xa) * (i + 0.5) / 4
            window(k, (xc, -0.52, 5.6), (0, -1, 0), 0.55, 1.5, 0.0, sill=False, lit=0.45)
        for i in range(5):
            minoan(S, xa + 0.9 + (xb - xa - 1.8) * i / 4, -5.6, 2.0, 9.45)
        box(S, xa - 0.3, -6.6, 9.45, xb + 0.3, 6.8, 10.3, C['ochre_dark'], PT['ashlar'], skip=())
        box(S, xa - 0.36, -6.66, 9.6, xb + 0.36, -6.5, 10.1, C['minoan'], PT['plain'], skip=())
        gable(S, xa - 0.4, xb + 0.4, -6.95, 0.0, 10.3, 2.3, C['bengara'], C['ochre'])
        gable(S, xa - 0.4, xb + 0.4, 0.0, 6.95, 10.3, 2.3, C['bengara'], C['ochre'])
        for xh in (xa + 0.9, xb - 0.9):
            horns(S, xh, -3.475, 12.45, 0.8)
    # the central stepped throne pavilion
    box(S, -5.0, -6.4, 2.0, 5.0, 6.2, 12.0, C['ochre'], PT['ashlar'])
    opening(S, (0, -6.46, 4.2), (0, -1, 0), 1.2, 2.2, 0.7, col=C['cedar'], kind='panel', pat=PT['boards'])
    for xc in (-2.8, 0.0, 2.8):
        window(k, (xc, -6.4, 10.4), (0, -1, 0), 0.6, 0.8, 0.35, frame=C['lime_lit'])
    for x in (-2.3, 2.3):
        minoan(S, x, -7.05, 2.0, 9.45, 0.9)
    box(S, -3.3, -7.7, 9.45, 3.3, -6.4, 10.3, C['ochre_dark'], PT['ashlar'], skip=())
    box(S, -3.36, -7.76, 9.6, 3.36, -7.6, 10.1, C['minoan'], PT['plain'], skip=())
    box(S, -5.2, -6.6, 12.0, 5.2, 6.4, 12.4, C['lime_lit'], PT['plain'], skip=())
    for x in (-4.0, -1.35, 1.35, 4.0):
        horns(S, x, -5.7, 12.4, 0.65)
    box(S, -4.0, -4.8, 12.4, 4.0, 4.8, 17.5, C['ochre'], PT['ashlar'])
    for xc in (-2.2, 0.0, 2.2):
        window(k, (xc, -4.8, 15.0), (0, -1, 0), 0.5, 0.9, 0.35, frame=C['lime_lit'])
    box(S, -4.2, -5.0, 17.5, 4.2, 5.0, 17.85, C['lime_lit'], PT['plain'], skip=())
    for x in (-2.8, 0.0, 2.8):
        horns(S, x, -4.25, 17.85, 0.55)
    box(S, -3.0, -3.2, 17.85, 3.0, 3.2, 22.0, C['ochre_dark'], PT['ashlar'])
    for x, y in ((-2.2, -2.2), (2.2, -2.2), (-2.2, 2.2), (2.2, 2.2)):
        minoan(S, x, y, 22.0, 25.2, 0.75)
    box(S, -1.5, -1.5, 22.0, 1.5, 1.5, 24.8, C['shade'], PT['plain'])   # the shaded throne room
    box(S, -2.9, -2.9, 25.2, 2.9, 2.9, 25.9, C['ochre_dark'], PT['ashlar'], skip=())
    box(S, -2.95, -2.95, 25.35, 2.95, 2.95, 25.75, C['minoan'], PT['plain'], skip=())
    horns(S, 0.0, 0.0, 25.9, 1.0, top=28.0)


# ------------------------------------------------------------------ 6. polygon: Samothrace Rose-Granite Obelisk [16, 16] 34 m
def build_polygon(k):
    S = k.S
    ngon(S, 8, 0, 0, 0.0, 0.6, 7.0, 6.9, C['violet_dark'], PT['rock'])
    ngon(S, 8, 0, 0, 0.6, 4.6, 6.3, 5.8, C['violet'], PT['rock'], top=False)
    ngon(S, 8, 0, 0, 4.6, 5.0, 6.05, 6.15, C['violet_dark'], PT['plain'])
    # the stone galley prow projecting seaward (Blender -y): hull wedge, raised forecastle, bronze ram, eyes
    bl, br, tip_lo, tip_hi = Vector((-3.0, -5.4, 0.6)), Vector((3.0, -5.4, 0.6)), Vector((0, -7.55, 1.5)), Vector((0, -7.75, 4.85))
    tl, tr = Vector((-3.2, -5.4, 4.85)), Vector((3.2, -5.4, 4.85))
    poly(S, [bl, tip_lo, tip_hi, tl], C['violet'], PT['rock'], out=(-1, -1, 0))
    poly(S, [tip_lo, br, tr, tip_hi], C['violet'], PT['rock'], out=(1, -1, 0))
    poly(S, [tl, tip_hi, tr], C['violet_dark'], PT['plain'], out=(0, 0, 1))
    poly(S, [bl, br, tip_lo], C['violet_dark'], PT['plain'], out=(0, 0, -1))
    fl, fr, ft = Vector((-2.2, -5.6, 4.85)), Vector((2.2, -5.6, 4.85)), Vector((0, -7.3, 4.85))
    up = Vector((0, 0, 0.9))
    poly(S, [fl, ft, ft + up, fl + up], C['rose_dark'], PT['ashlar'], out=(-1, -1, 0))
    poly(S, [ft, fr, fr + up, ft + up], C['rose_dark'], PT['ashlar'], out=(1, -1, 0))
    poly(S, [fl + up, ft + up, fr + up], C['rose'], PT['plain'], out=(0, 0, 1))
    poly(S, [fr, fl, fl + up, fr + up], C['rose_dark'], PT['ashlar'], out=(0, 1, 0))
    ram = [Vector((-0.55, -7.3, 0.9)), Vector((0.55, -7.3, 0.9)), Vector((0, -7.95, 1.25)), Vector((0, -7.3, 1.75))]
    for a, b, c in ((ram[0], ram[2], ram[3]), (ram[2], ram[1], ram[3]), (ram[0], ram[1], ram[2]), (ram[1], ram[0], ram[3])):
        poly(S, [a, b, c], C['bronze'], PT['metal'], out=(a + b + c) / 3 - sum(ram, Vector()) / 4)
    for sx in (-1, 1):   # the painted prow eyes (limestone discs on each bow face)
        n = Vector((sx * 2.27, -3.0, 0)).normalized()
        cpt = Vector((sx * 1.2, -6.76, 3.4)) + n * 0.09
        opening(S, cpt, n, 0.36, 0.22, 0.12, col=C['lime_lit'], kind='panel')
    # upper plinth, moulded cornice, the obelisk and its electrum pyramidion
    frustum(S, (0, 0), (0, 0), 5.0, 8.2, (2.7, 2.7), (2.5, 2.5), C['rose_dark'], PT['ashlar'])
    frustum(S, (0, 0), (0, 0), 8.2, 8.6, (2.62, 2.62), (2.85, 2.85), C['rose'], PT['plain'])
    frustum(S, (0, 0), (0, 0), 8.6, 20.0, (1.75, 1.75), (1.4, 1.4), C['rose'], PT['plain'], top=False)
    frustum(S, (0, 0), (0, 0), 20.0, 31.4, (1.4, 1.4), (1.05, 1.05), C['rose'], PT['plain'], top=True)
    pyramid(S, 0, 0, 31.4, 34.0, 1.05, 1.05, C['electrum'], PT['metal'])
    # four low ashlar torch pilasters with bronze bowls and warm flames (polygon_lamps)
    for sx in (-1, 1):
        for sy in (-1, 1):
            x, y = sx * 3.5, sy * 3.5
            box(S, x - 0.4, y - 0.4, 5.0, x + 0.4, y + 0.4, 8.0, C['violet'], PT['ashlar'])
            box(S, x - 0.5, y - 0.5, 8.0, x + 0.5, y + 0.5, 8.3, C['rose'], PT['plain'], skip=())
            ngon(k.S, 8, x, y, 8.3, 8.75, 0.25, 0.45, C['bronze'], PT['metal'])
            lathe(k.E, 6, x, y, [(0.34, 8.7), (0.26, 9.0), (0.0, 9.5)], C['lamp'], PT['plain'], smooth=False)


# ------------------------------------------------------------------ 7. hyperliquid: Ortygia Basalt Observatory Drum [20, 18] 26 m
def build_hyperliquid(k):
    S = k.S
    cy = 1.6
    frustum(S, (0, cy), (0, cy), 0.0, 6.0, (9.6, 7.2), (9.0, 6.6), C['basalt'], PT['rock'])
    box(S, -9.4, -8.7, 5.2, 9.4, -4.9, 6.0, C['basalt_lit'], PT['ashlar'], skip=())   # the cantilevered sea deck
    for x in (-7.5, -2.5, 2.5, 7.5):   # angled basalt buttresses under the deck
        for sx in (-1, 1):
            poly(S, [(x + sx * 0.45, -5.2, 0.8), (x + sx * 0.45, -5.2, 5.2), (x + sx * 0.45, -8.5, 5.2)], C['basalt'],
                 PT['rock'], out=(sx, 0, 0))
        poly(S, [(x - 0.45, -5.2, 0.8), (x + 0.45, -5.2, 0.8), (x + 0.45, -8.5, 5.2), (x - 0.45, -8.5, 5.2)], C['basalt'],
             PT['rock'], out=(0, -1, -1))
    box(S, -9.4, -8.7, 6.0, 9.4, -8.2, 6.9, C['basalt_lit'], PT['ashlar'])
    box(S, -9.5, -8.8, 6.9, 9.5, -8.1, 7.1, C['hl_lime'], PT['plain'], skip=())
    for sx in (-1, 1):
        box(S, sx * 9.4 - (0.5 if sx > 0 else 0), -8.2, 6.0, sx * 9.4 + (0.5 if sx < 0 else 0), -4.9, 6.9, C['basalt_lit'], PT['ashlar'])
    # the octagonal observatory drum
    ngon(S, 8, 0, cy, 6.0, 16.4, 5.0, 4.85, C['hl_lime'], PT['ashlar'], top=False)
    ngon(S, 8, 0, cy, 11.0, 11.6, 5.02, 5.0, C['jade'], PT['plain'], top=False)
    ngon(S, 8, 0, cy, 16.4, 16.9, 5.1, 5.35, C['hl_lime'], PT['plain'])
    opening(S, (0, cy - 5.0 - 0.06, 8.2), (0, -1, 0), 0.9, 1.9, 0.6, col=C['bronze_dark'], kind='panel', pat=PT['boards'])
    # the seafront colonnade (front half ring), entablature and a jade lean-to roof back to the drum
    R, angs = 6.7, [math.radians(a) for a in range(-165, -14, 25)]
    tops = []
    for a in angs:
        x, y = R * math.cos(a), cy + R * math.sin(a)
        column(S, x, y, 6.0, 11.2, 0.33, 0.28, C['hl_lime'], cap=C['lime_lit'])
        tops.append(Vector((x, y, 11.45)))
    for i in range(len(tops) - 1):
        rod(S, tops[i], tops[i + 1], 0.42, C['hl_lime'], 4, smooth=False, twist=math.pi / 4)
    outer = [Vector((7.1 * math.cos(a), cy + 7.1 * math.sin(a), 11.75)) for a in angs]
    inner = [Vector((4.9 * math.cos(a), cy + 4.9 * math.sin(a), 13.1)) for a in angs]
    for i in range(len(angs) - 1):
        poly(S, [outer[i], outer[i + 1], inner[i + 1], inner[i]], C['jade'], PT['metal'],
             out=(outer[i] + outer[i + 1]) / 2 - Vector((0, cy, 0)) + Vector((0, 0, 8)))
    # clerestory stage with warm windows, cornice, ribbed patinated-bronze dome, oculus lantern, finial
    ngon(S, 8, 0, cy, 16.9, 20.4, 4.3, 4.25, C['hl_lime'], PT['ashlar'], top=False)
    for j in range(8):
        ang = -math.pi / 2 + TAU * j / 8
        n = Vector((math.cos(ang), math.sin(ang), 0))
        window(k, Vector((0, cy, 18.4)) + n * 4.28, n, 0.75, 0.95, 0.4, frame=C['hl_lime'])
    for p in ring_pts(8, 0, cy, 16.9, 4.3):
        rod(S, p, (p.x, p.y, 20.4), 0.16, C['jade_dark'], 4, smooth=False)
    ngon(S, 8, 0, cy, 20.4, 20.8, 4.45, 4.6, C['jade_dark'], PT['plain'])
    prof = [(4.3 * math.cos(t), 20.8 + 3.95 * math.sin(t)) for t in (0.0, 0.35, 0.7, 1.02, 1.3, 1.5)]
    prof[-1] = (0.62, prof[-1][1])
    lathe(S, 16, 0, cy, prof, C['jade'], PT['metal'], smooth=True)
    for j in range(8):
        ang = -math.pi / 2 + math.pi / 16 + TAU * j / 8
        d = Vector((math.cos(ang), math.sin(ang), 0))
        pts = [Vector((0, cy, z)) + d * (a + 0.07) for a, z in prof]
        for i in range(len(pts) - 1):
            rod(S, pts[i], pts[i + 1], 0.1, C['bronze'], 4, smooth=False, pat=PT['metal'])
    zt = prof[-1][1]
    ngon(S, 8, 0, cy, zt - 0.05, zt + 0.7, 0.62, 0.55, C['bronze'], PT['metal'])
    rod(S, (0, cy, zt + 0.6), (0, cy, 26.0), 0.09, C['gilt'], 6, cap=True, smooth=False, pat=PT['metal'])


BUILD = dict(tron=build_tron, solana=build_solana, base=build_base, arbitrum=build_arbitrum, bsc=build_bsc,
             polygon=build_polygon, hyperliquid=build_hyperliquid)


# ------------------------------------------------------------------ scene, contract, export
def export_materials():
    for nm in ('hb_opaque', 'hb_window', 'hb_emissive'):
        m = material(nm)
        try:
            m.use_nodes = True
        except Exception:
            pass
        p = m.node_tree.nodes.get('Principled BSDF')
        if p is not None and nm == 'hb_opaque' and not any(n.type == 'ATTRIBUTE' for n in m.node_tree.nodes):
            a = m.node_tree.nodes.new('ShaderNodeAttribute'); a.attribute_name = 'Col'
            m.node_tree.links.new(a.outputs['Color'], p.inputs['Base Color'])
        if p is not None:
            p.inputs['Roughness'].default_value = 0.8
            if nm == 'hb_emissive':
                p.inputs['Base Color'].default_value = (*C['lamp'], 1.0)
            elif nm == 'hb_window':
                p.inputs['Base Color'].default_value = (*lin('#2A3A4C'), 1.0)
        m.use_backface_culling = True


def build(slug):
    reset_scene()
    export_materials()
    k = Kit(sum(map(ord, slug)))
    BUILD[slug](k)
    root = empty(f'monument_{slug}')
    chain, arche, fp, h = SPEC[slug]
    root['runtime'] = f'port monument {slug} ({arche}): origin = plaza centre, front = glTF +Z, footprint {fp}, {h} m'
    to_object(k.S, slug, 'hb_opaque', parent=root)
    if k.W.f:
        to_object(k.W, f'{slug}_windows', 'hb_window', parent=root)
    if k.E.f:
        to_object(k.E, f'{slug}_lamps', 'hb_emissive', parent=root)
    for name, hub, i in k.sails:
        piv = empty(name, tuple(hub), parent=root)
        piv['runtime'] = 'windmill hub: rotate rotation.z (glTF local +Z = the seaward shaft axis)'
        w = to_object(build_wheel(i, hub), f'{name}_wheel', 'hb_opaque', parent=piv, origin=tuple(hub))
        w.location = (0, 0, 0)     # pivot-local: to_object authored it about the hub, the pivot carries the hub
    bpy.context.view_layer.update()
    return root


def contract(slug, root):
    chain, arche, (W, D), H = SPEC[slug]
    objs = {o.name: o for o in descendants(root)}
    assert objs.get(slug) is not None and objs[slug].data.materials[0].name == 'hb_opaque', f'{slug}: opaque mesh'
    for suf, mat in NEED[slug].items():
        o = objs.get(slug + suf)
        assert o is not None and o.type == 'MESH' and o.data.materials[0].name == mat, f'{slug}: missing {slug + suf} ({mat})'
    meshes = [o for o in objs.values() if o.type == 'MESH']
    pts = [o.matrix_world @ v.co for o in meshes for v in o.data.vertices]
    lo = [min(p[i] for p in pts) for i in range(3)]
    hi = [max(p[i] for p in pts) for i in range(3)]
    eps = 1e-3
    assert -W / 2 - eps <= lo[0] and hi[0] <= W / 2 + eps, f'{slug}: x {lo[0]:.3f}..{hi[0]:.3f} outside {W}'
    assert -D / 2 - eps <= lo[1] and hi[1] <= D / 2 + eps, f'{slug}: y {lo[1]:.3f}..{hi[1]:.3f} outside {D}'
    assert abs(lo[2]) <= eps, f'{slug}: base not flush on z = 0 ({lo[2]:.3f})'
    assert H - 0.25 <= hi[2] <= H + eps, f'{slug}: crest {hi[2]:.3f} != {H}'
    sails = {}
    if slug == 'solana':
        for i, mx in enumerate(MILL_X):
            p = objs.get(f'windmill_sail_{i}')
            assert p is not None and p.type == 'EMPTY', f'windmill_sail_{i} pivot'
            w = objs.get(f'windmill_sail_{i}_wheel')
            assert w is not None and w.parent == p and w.type == 'MESH', f'windmill_sail_{i}_wheel'
            hub = p.matrix_world.translation
            assert abs(hub.x - mx) < 1e-3, f'windmill_sail_{i} at x {hub.x}'
            assert tuple(p.rotation_euler) == (0.0, 0.0, 0.0), 'pivots carry no authored rotation'
            # the swept disc (any rotation about the shaft) must stay inside the plaza and clear of the terrace
            rmax = max(math.hypot(v.co.x, v.co.z) for v in w.data.vertices)
            assert hub.x - rmax >= -W / 2 and hub.x + rmax <= W / 2, f'windmill_sail_{i} sweeps off the plaza'
            assert hub.z + rmax <= H and hub.z - rmax >= 2.4, f'windmill_sail_{i} sweep {hub.z - rmax:.2f}..{hub.z + rmax:.2f}'
            sails[p.name] = dict(hub=[round(hub.x, 3), round(hub.z, 3), round(-hub.y, 3)], sweep_r=round(rmax, 3))
        assert len(MILL_X) == 3 and MILL_X[1] - MILL_X[0] > 2 * SAIL_R + 0.2, 'neighbouring wheels collide'
    tris = tri_count(meshes)
    assert tris <= TRI_CEILING, f'{slug}: {tris} triangles > {TRI_CEILING}'
    return dict(tris=tris, bbox=dict(min=[round(x, 3) for x in lo], max=[round(x, 3) for x in hi]), sails=sails)


def glb_json(path):
    b = open(path, 'rb').read()
    magic, ver, ln = struct.unpack_from('<4sII', b, 0)
    assert magic == b'glTF' and ver == 2
    clen, ctype = struct.unpack_from('<II', b, 12)
    return json.loads(b[20:20 + clen])


def verify_glb(slug, path):
    """The compressed runtime file: meshopt-compressed, node names, triangle count, size, gltf-validator 0 errors."""
    g = glb_json(path)
    names = {n.get('name') for n in g.get('nodes', [])}
    need = {f'monument_{slug}', slug} | {slug + s for s in NEED[slug]}
    if slug == 'solana':
        need |= {f'windmill_sail_{i}' for i in range(3)} | {f'windmill_sail_{i}_wheel' for i in range(3)}
    assert need <= names, f'{slug}: GLB lacks nodes {sorted(need - names)}'
    assert 'EXT_meshopt_compression' in g.get('extensionsUsed', []), f'{slug}: not meshopt-compressed'
    tris = sum(g['accessors'][p['indices']]['count'] // 3 for m in g['meshes'] for p in m['primitives'])
    assert tris <= TRI_CEILING
    if slug == 'solana':
        for n in g['nodes']:
            if n.get('name', '').startswith('windmill_sail_') and not n['name'].endswith('_wheel'):
                i = int(n['name'][-1])
                t = n.get('translation', [0, 0, 0])
                assert abs(t[0] - MILL_X[i]) < 1e-3 and 'rotation' not in n and 'scale' not in n, f'{n["name"]} pivot moved: {n}'
    size = os.path.getsize(path)
    assert size <= BYTE_CEILING, f'{slug}: {size} B > {BYTE_CEILING} B'
    js = ("const v=require('gltf-validator');const b=require('fs').readFileSync(process.argv[1]);"
          "v.validateBytes(new Uint8Array(b)).then(r=>console.log(JSON.stringify({errors:r.issues.numErrors,"
          "warnings:r.issues.numWarnings,infos:r.issues.numInfos,"
          "messages:r.issues.messages.filter(m=>m.severity===0).slice(0,5)})));")
    r = subprocess.run(['node', '-e', js, path], capture_output=True, text=True, timeout=300, cwd=ROOT)
    assert r.returncode == 0, f'gltf-validator failed to run: {r.stderr[-600:]}'
    val = json.loads(r.stdout.strip().splitlines()[-1])
    assert val['errors'] == 0, f'{slug}: gltf-validator errors {val["messages"]}'
    return dict(tris_glb=tris, bytes=size, validator=dict(errors=val['errors'], warnings=val['warnings']))


def export(slug, root):
    os.makedirs(RAW, exist_ok=True)
    os.makedirs(PUB, exist_ok=True)
    objs = descendants(root)
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = root
    raw = os.path.join(RAW, f'{slug}.raw.glb')
    bpy.ops.export_scene.gltf(filepath=raw, export_format='GLB', use_selection=True, export_apply=False,
                              export_vertex_color='NAME', export_vertex_color_name='Col', export_all_vertex_colors=False,
                              export_attributes=False, export_extras=True, export_yup=True, export_morph=False,
                              export_materials='EXPORT', export_normals=True, export_texcoords=False,
                              export_image_format='NONE', export_animations=False)
    out = os.path.join(PUB, f'{slug}.glb')
    r = subprocess.run(['node', 'scripts/harbour/meshopt.mjs', raw, out, 'high'], capture_output=True, text=True,
                       timeout=600, cwd=ROOT)
    assert r.returncode == 0, f'meshopt failed: {r.stderr[-800:]}'
    with open(out + '.gz', 'wb') as fh:
        subprocess.run(['gzip', '-9', '-n', '-c', out], stdout=fh, check=True)
    rep = verify_glb(slug, out)
    rep.update(bytes_gz=os.path.getsize(out + '.gz'), kb_raw=round(os.path.getsize(raw) / 1024, 1))
    return rep


def main():
    report = {}
    for slug in SPEC:
        if ONLY and slug not in ONLY:
            continue
        root = build(slug)
        info = contract(slug, root)
        if not NO_AO:
            import pharos_bake
            info['ao'] = pharos_bake.bake_ao([o for o in descendants(root) if o.name == slug])
        info['palette_corners'] = palette_check(descendants(root))
        info.update(export(slug, root))
        report[slug] = info
        print('PORT_MONUMENT', slug, json.dumps(info))
    os.makedirs(RAW, exist_ok=True)
    json.dump(report, open(os.path.join(RAW, 'ports.export.json'), 'w'), indent=1)
    print('PORT_MONUMENTS_OK', json.dumps({s: (r['tris'], r['bytes'], r['bytes_gz']) for s, r in report.items()}))


main()
