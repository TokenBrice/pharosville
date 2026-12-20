"""The Pharos of Alexandria, v3 (PharosVille 2.0 "Living Woodblock Archipelago") - geometry.

"Alexandria is the noun, the garden is the grammar, the woodblock is the press." The historical three-stage Pharos
(square -> octagon -> cylinder) on a fortress courtyard bastion, each setback crowned by a dark-slate upturned
setback eave over a Bengara-ochre timber bracket gallery (an eave, never a pagoda: one eave per setback, stone
between). Built for the woodblock press: big clean planes, crisp creases and deep undercuts, no micro-facets.

    plinth    0..8 m    46 m battered ashlar bastion on a two-step krepis, crenellated parapet, four projecting
                        corner turrets carrying stone tripod braziers (brazier_0..3, courtyard_embers) and bronze
                        pigna (pine-cone) finials on their outer merlons, a 20-step grand stair up the front
                        (causeway_gate at its foot) through a pylon gate (a blind round arch sunk in each pier's face)
    tier 1    8..48 m   battered square 24 -> 18 m: alternating quoins, two string courses with chamfered bed
                        mouldings, deeply recessed lancets, lancet portal (door); stone cornice + a 1.35 m Bengara
                        bracket collar + square slate eave (47..50 m, apothem 13.95: a bold upturned woodblock flare,
                        a warm #FFE7AB ridge trim and a 0.72 m fascia ending in a gilt drip-fillet)
    tier 2    50..76 m  octagonal drum (circumradius 8.4 -> 8.0): quoined corner ribs, string course, two lancet
                        rows; stone cornice + 1.35 m Bengara bracket collar + octagonal slate eave (75..78 m, 4 m
                        reach, trimmed, 0.72 m fascia with its gilt drip-fillet)
    tier 3    78..94 m  cylindrical tholos: lancet podium (78..85), gallery floor + parapet at Z_GAL 85.0, eight
                        fluted limestone columns at r 5.4 framing the fire, brazier and turning bronze mirror
    cupola    94..101 m slate eave collar, a dark vent ring (smoke_emitter 96.35 m sits in it), ribbed slate dome
                        with gilt ribs
    statue    101..108.225 m gilded navigator (steering oar, raised hand) before an 8-spoke rayed Ptolemaic
                        sun-wheel; the zenith ray's tip is the statue top

Runtime contract (export.py contract(), scripts/harbour/check-civic-contract.mjs): identical anchors to v1/v2 -
lantern 88.2, mirror 87.4 (no tilt), fire_emitter 87.55, smoke_emitter 96.35, Z_GAL 85.0, statue top 108.225.
Blender units = metres, Z up, origin = the plinth centre at krepis foot, FRONT (door, stair) = -Y.
Every hb_opaque colour sits outside the One Scarlet alarm band (woodblock-palette.ts isAlarmScarlet()).

AO border quads (pharos_bake.py): every setback joint (krepis, bastion foot, courtyard deck at the socle and the
parapet, the socle steps, each tier's foot, the gallery floor, the stair's treads) is laid as a strip <= 1.5 m wide
whose corners carry a weight (MB paint, _PAINT = 1 + w): the bake darkens the joint corner at full strength and fades
to the authored colour at the strip's far edge, so the AO grounds each step without bleeding up the sunlit planes. A
border corner that would sit inside a neighbouring solid (a turret, a pylon, a rib) gets weight 0, never black AO.
"""
import math
from contextlib import contextmanager
from mathutils import Vector
from hb_lib import MB, box, box2, rod, lin, to_object, empty
import pharos_geo as v1
import pharos_v2 as v2
from pharos_geo import ngon_frustum, quad, face_frame, PT, TAU, FIRE_Z, MIRROR_Z

VERSION = 3
HEX3 = {
    # warm Alexandrian limestone ladder in Mediterranean sun (lit faces / mid / trim / shade / recessed courses)
    'lime_lit': '#F2E5C6', 'lime': '#E4D6B6', 'lime_mid': '#D4C5A3', 'lime_shade': '#C4B391', 'ashlar_dark': '#968A74',
    'paving': '#DDCEAE', 'paving_band': '#C9B793', 'reveal': '#A99A7D',
    # dark slate eaves & cupola (Prussian-night slate)
    'slate_dark': '#182736', 'slate': '#334558', 'slate_mid': '#253547',
    # Bengara red-ochre timber (non-scarlet lacquer), its deep shadow course & cedar
    'bengara': '#8C4A36', 'bengara_dark': '#6A3628', 'bengara_deep': '#4E281F', 'cedar': '#564133',
    # warm paper-gold ridge trim along every eave edge (dielectric: too bright for metal.ts gilt)
    'eave_trim': '#FFE7AB',
    # metals: gilt ribs, finial gilt (tuned to classify as gilt in metal.ts), highlight, bronze
    'gilt_rib': '#C9A056', 'gilt': '#D9AB4A', 'gilt_hi': '#FFE7AB', 'gilt_deep': '#A77D38',
    'bronze': '#8A6234', 'bronze_dark': '#4A3826',
    # non-opaque materials (the runtime swaps them by name; the ember sits at H >= 36 deg like every other pigment)
    'coal': '#2A1F1A', 'ember': '#FFBC4A', 'mirror': '#E2B060',
}
C = {k: lin(v) for k, v in HEX3.items()}

# ------------------------------------------------------------------ dimensions (metres)
KREPIS = ((0.0, 0.5, 25.6), (0.5, 1.0, 25.0))     # (z0, z1, half)
BAS_Z0, BAS_Z1 = 1.0, 7.0                         # bastion walls; deck (courtyard pavement) at 7.0
BAS_H0, BAS_H1 = 23.2, 22.4
DECK = 7.0
TUR_C, TUR_H0, TUR_H1, TUR_Z1 = 21.8, 3.0, 2.8, 10.2   # corner turrets (centre, half at foot/top, deck)
STAIR_N, STAIR_W = 20, 4.0
STAIR_Y1 = -BAS_H1                                 # top of the stair (gate threshold) at the deck
STAIR_RUN = 0.54
STAIR_Y0 = STAIR_Y1 - STAIR_N * STAIR_RUN          # -33.2: the causeway meets the stair here

T1_Z0, T1_Z1 = 8.0, 48.0
T1_H0, T1_H1 = 12.0, 9.0
T1_WALL_TOP = 46.1                                 # v3.2: was 46.6, the cornice steps down for the 1.35 m collar
T1_COLLAR = (46.75, 48.1)                          # Bengara bracket collar (v3.1: 47.25..48.1, 0.85 m)
T1_STRINGS = (21.0, 34.0)
T2_Z0, T2_Z1, T2_WALL_TOP = 50.0, 76.0, 74.45      # v3.2: wall top was 75.0
T2_BATTER_TOP = 75.0                               # the drum's batter keeps its v3.1 run (the lancets stay put)
T2_COLLAR = (74.95, 76.3)                          # (v3.1: 75.5..76.3, 0.8 m)
T2_R0, T2_R1 = 8.4, 8.0                            # octagon circumradius
FASCIA = 0.72                                      # setback eave fascia depth (v3.1: 0.55 / 0.48)
FILLET = (0.12, 0.07)                              # gilt drip-fillet at the fascia's foot: height, projection
COLLAR_PROUD = 0.2                                 # the collar band stands this far proud of the wall top
AO_H = 1.2                                         # AO border band height / width at a joint (<= 1.5 m)
# setback eaves: v3.0 projected 3.6 m (tier 1, to apothem 12.7) and 3.0 m (tier 2) past the cornice; v3.1 reaches
# ~30-35 % further so the three-stage silhouette steps read at the 410 m Passage and the 1,280 m Atlas
T1_EAVE_OUT, T1_GAL_OUT = 13.95, 12.6              # apothems of the tier-1 eave fascia / bracket heads
T2_EAVE_REACH, T2_GAL_REACH = 4.0, 3.15            # tier-2 eave / bracket reach past the cornice apothem
T3_Z0 = 78.0
T3_R = 6.1                                         # tholos podium (16-gon circumradius)
Z_GAL = 85.0                                       # gallery / lantern floor (contract)
COL_R = 5.4                                        # tholos column ring
LAN_TOP = 93.25                                    # column abacus top / entablature foot
SMOKE_Z = 96.35                                    # vent ring (contract)
DOME_Z0 = 97.2
STATUE_Z = 101.0
STATUE_TOP = 108.225                               # contract
# P3-B the Tide-Stone (Kaigan-ishi): a dressed limestone tablet on the seaward front bastion face (face 0, u = x), right
# of the gate, between the gate pylon (|x| <= 8.9) and the NE turret's base course (|x| >= 18.55). Its field (node
# tide_stone, hb_opaque, TEXCOORD_0: u 0..1 left -> right seen from the sea = the 30 PSI days, v 0..1 bottom -> top =
# PSI 0..100) is carved at runtime (world/tide-stone.ts); the bevelled frame belongs to the tower. The field stands
# TIDE_PROUD[1] proud of the battered wall: 0.03 m proud of the string course (0.12 m) it covers, so nothing z-fights.
TIDE_U = (9.6, 18.0)                               # field span along the front face (x)
TIDE_Z = (2.2, 5.4)                                # field foot / head (above the 1.9 m base course)
TIDE_FRAME, TIDE_BEVEL = 0.26, 0.08                # frame width round the field; bevel width (frame face -> field)
TIDE_PROUD = (0.22, 0.15)                          # frame face / field face, metres proud of the battered wall
TIDE_SEGS = 10                                     # the field's quad strip (3 days a quad)


def h1(z):
    return T1_H0 + (T1_H1 - T1_H0) * (z - T1_Z0) / (T1_Z1 - T1_Z0)


def r2(z):
    return T2_R0 + (T2_R1 - T2_R0) * (z - T2_Z0) / (T2_BATTER_TOP - T2_Z0)


def bas_h(z):
    return BAS_H0 + (BAS_H1 - BAS_H0) * (z - BAS_Z0) / (BAS_Z1 - BAS_Z0)


def sqf(S, z0, z1, a0, a1, col, pat=PT['plain'], top=True, bot=False, cx=0.0, cy=0.0):
    """Square frustum by half-widths (apothems)."""
    ngon_frustum(S, 4, z0, z1, a0 * math.sqrt(2), a1 * math.sqrt(2), col, pat, rot=math.pi / 4, top=top, bot=bot, cx=cx, cy=cy)


def ngf(S, n, z0, z1, a0, a1, col, pat=PT['plain'], top=True, bot=False, rot=None, cx=0.0, cy=0.0):
    """Regular n-gon frustum by apothems about the vertical axis through (cx, cy), flat faces centred on the angles
    TAU*k/n (corners at +-pi/n)."""
    k = 1.0 / math.cos(math.pi / n)
    ngon_frustum(S, n, z0, z1, a0 * k, a1 * k, col, pat, rot=math.pi / n if rot is None else rot, top=top, bot=bot,
                 cx=cx, cy=cy)


def disc_down(S, n, z, r, col, pat=PT['plain'], rot=0.0):
    """A downward-facing n-gon (ceilings, soffits)."""
    ids = [S.vert((r * math.cos(rot + TAU * k / n), r * math.sin(rot + TAU * k / n), z)) for k in range(n)]
    S.face(ids[::-1], col, pat)


def lathe(S, prof, col, pat=PT['plain'], segs=16, smooth=False, cx=0.0, cy=0.0, rot=0.0, cols=None):
    """Surface of revolution about the vertical axis through (cx, cy); prof = [(r, z)] bottom -> top."""
    rings = []
    for r, z in prof:
        if r < 1e-4:
            rings.append([S.vert((cx, cy, z))] * segs)
        else:
            rings.append([S.vert((cx + r * math.cos(rot + TAU * k / segs), cy + r * math.sin(rot + TAU * k / segs), z))
                          for k in range(segs)])
    for i in range(len(rings) - 1):
        c = cols[i] if cols else col
        for k in range(segs):
            k2 = (k + 1) % segs
            S.face((rings[i][k], rings[i][k2], rings[i + 1][k2], rings[i + 1][k]), c, pat, smooth=smooth)


# ------------------------------------------------------------------ AO border quads, oriented faces
def _key(p):
    return (round(p[0], 4), round(p[1], 4), round(p[2], 4))


def oface(S, pts, col, pat=PT['plain'], nrm=None, ws=None):
    """A face on its own vertices, wound so its normal points along nrm (when given). ws: per-corner AO border
    weights in [0, 1] (_PAINT = 1 + w; pharos_bake.bake_ao bakes the face whatever its size and fades the shade to
    the authored colour where w = 0)."""
    pts, ws = [Vector(p) for p in pts], (list(ws) if ws is not None else None)
    keep = [i for i in range(len(pts)) if (pts[i] - pts[i - 1]).length > 1e-5]      # mitred ends: drop repeats
    pts, ws = [pts[i] for i in keep], ([ws[i] for i in keep] if ws is not None else None)
    if len(pts) < 3:
        return
    if nrm is not None:
        n = Vector((0.0, 0.0, 0.0))
        for i, p in enumerate(pts):
            q = pts[(i + 1) % len(pts)]
            n += Vector(((p.y - q.y) * (p.z + q.z), (p.z - q.z) * (p.x + q.x), (p.x - q.x) * (p.y + q.y)))
        if n.dot(Vector(nrm)) < 0:
            pts = pts[::-1]
            ws = ws[::-1] if ws else ws
    ids = [S.vert(tuple(p)) for p in pts]
    paint = None
    if ws is not None:
        wm = {_key(p): 1.0 + max(0.0, min(1.0, w)) for p, w in zip(pts, ws)}
        paint = lambda v: wm[_key(v)]
    S.face(ids, col, pat, paint=paint)


@contextmanager
def ao_by_z(S, z0, h, w=1.0):
    """Faces built inside are AO border faces weighted by height: w at z0 (the joint), 0 from z0 + h up."""
    S.paint = lambda v: 1.0 + w * max(0.0, min(1.0, 1.0 - (v.z - z0) / h))
    try:
        yield
    finally:
        S.paint = 0.0


def _pieces(lo0, hi0, lo1, hi1, seg):
    """Split the interval [lo0, hi0] (at one edge) / [lo1, hi1] (at the other) into <= seg pieces."""
    n = max(1, math.ceil(max(hi0 - lo0, hi1 - lo1) / seg - 1e-6)) if seg else 1
    for j in range(n):
        yield (lo0 + (hi0 - lo0) * j / n, lo0 + (hi0 - lo0) * (j + 1) / n,
               lo1 + (hi1 - lo1) * j / n, lo1 + (hi1 - lo1) * (j + 1) / n)


def hring(S, n, z, a_in, a_out, col, pat=PT['plain'], w_in=1.0, w_out=0.0, spans=None, seg=None, mask=None, ao=True):
    """A level ring on a regular n-gon (faces centred on TAU*k/n, like ngf) between apothems a_in..a_out at z: a
    tread, a deck strip. As AO border quads (ao) the corners at a_in weigh w_in and those at a_out w_out, 0 where
    mask(dv, u, a) is False. spans(dv) -> [(u0, u1)] intervals along the side (u along the side's tangent; default
    the whole side, mitred at the corners), each cut into pieces <= seg m."""
    tn = math.tan(math.pi / n)
    for k in range(n):
        a = TAU * k / n
        dv = Vector((math.cos(a), math.sin(a), 0)); tv = Vector((-math.sin(a), math.cos(a), 0))
        P = lambda u, r: dv * r + tv * u + Vector((0, 0, z))
        sp = spans(dv) if spans else None
        for u0, u1 in (sp if sp is not None else [(-1e9, 1e9)]):
            lo0, hi0, lo1, hi1 = max(u0, -a_in * tn), min(u1, a_in * tn), max(u0, -a_out * tn), min(u1, a_out * tn)
            if hi0 - lo0 < 1e-4 and hi1 - lo1 < 1e-4:
                continue
            for i0, i1, o0, o1 in _pieces(lo0, max(hi0, lo0), lo1, max(hi1, lo1), seg):
                pts = [P(i0, a_in), P(i1, a_in), P(o1, a_out), P(o0, a_out)]
                ws = None
                if ao:
                    ws = [w if mask is None or mask(dv, u, r) else 0.0
                          for w, u, r in ((w_in, i0, a_in), (w_in, i1, a_in), (w_out, o1, a_out), (w_out, o0, a_out))]
                oface(S, pts, col, pat, nrm=(0, 0, 1), ws=ws)


def vband(S, pt, z0, z1, col, pat=PT['ashlar'], w0=1.0, w1=0.0, spans=((-1e9, 1e9),), seg=6.0, mask=None,
          inward=False):
    """A wall strip z0..z1 on the plane pt(u, z, e) (e outward; see wall()) laid as AO border quads: weight w0 at z0,
    w1 at z1, 0 where mask(u) is False; spans = [(u0, u1)] intervals, each cut into pieces <= seg m. inward: the
    face looks the other way (a parapet's courtyard face)."""
    for u0, u1 in spans:
        for a0, b0, a1, b1 in _pieces(u0, u1, u0, u1, seg):
            pts = [pt(a0, z0, 0), pt(b0, z0, 0), pt(b1, z1, 0), pt(a1, z1, 0)]
            ws = [w0 if mask is None or mask(u) else 0.0 for u in (a0, b0)] + \
                 [w1 if mask is None or mask(u) else 0.0 for u in (b1, a1)]
            if inward:
                pts, ws = pts[::-1], ws[::-1]
            oface(S, pts, col, pat, ws=ws)


def soffit_fn(n, z_out, a_out, lift, thick, z_sof, a_sof, m, ext, flare):
    """The height of an eave()'s soffit at tangential offset u (from a face's centre) and apothem a: the plane from
    the gallery top (z_sof at a_sof) down/out to the fascia foot, following the corner upsweep (piecewise linear over
    the eave's m samples per side, as eave() lays it), so the bracket arms meet it cleanly."""
    tn = math.tan(math.pi / n)

    def w_at(s):
        x = min(max(s, 0.0), 1.0) * m
        j = min(int(x), m - 1)
        w0, w1 = abs(2 * j / m - 1) ** flare, abs(2 * (j + 1) / m - 1) ** flare
        return w0 + (w1 - w0) * (x - j)

    def z(u, a):
        w = w_at(0.5 + u / (2 * a * tn))
        zb = z_out + lift * w - thick * (1 - 0.3 * w)
        return z_sof + (zb - z_sof) * (a - a_sof) / (a_out * (1 + ext * w) - a_sof)
    return z


def bed(S, n, z0, a0, z1, a1):
    """A chamfered bed moulding under a string course on a regular n-gon: a sloped ring from the wall (apothem a0
    at z0) out to the course's lower outer edge (a1 at z1), facing down and out."""
    kc, rot = 1.0 / math.cos(math.pi / n), math.pi / n
    for k in range(n):
        p = [Vector((a * kc * math.cos(rot + TAU * j / n), a * kc * math.sin(rot + TAU * j / n), z))
             for j, a, z in ((k, a0, z0), (k + 1, a0, z0), (k + 1, a1, z1), (k, a1, z1))]
        mid = (p[0] + p[1]) / 2
        oface(S, p, C['lime_mid'], PT['plain'], nrm=Vector((mid.x, mid.y, 0)).normalized() - Vector((0, 0, 1)))


# ------------------------------------------------------------------ walls, lancets, eaves
def wall(S, pt, half, z0, z1, holes, col, pat=PT['ashlar'], border=None):
    """A planar wall face u in [-half(z), half(z)] x z0..z1 described by pt(u, z, e), with rectangular holes
    (uc, hw, za, zb) cut out. col may be a function of the band's bottom z. border = (h, w, seg, ucuts, mask): the
    foot z0..z0+h is laid as AO border quads (weight w at z0, 0 at z0 + h), cut at the u values ucuts and into
    pieces <= seg m, a corner weighing 0 where mask(u) is False (buried in a rib)."""
    cuts = sorted({z0, z1, *[h[2] for h in holes], *[h[3] for h in holes], *([z0 + border[0]] if border else [])})
    for za, zb in zip(cuts, cuts[1:]):
        act = sorted((h for h in holes if h[2] <= za + 1e-6 and zb <= h[3] + 1e-6), key=lambda h: h[0])
        edges = [(-half(za), -half(zb))]
        for uc, hw, _, _ in act:
            edges.append((uc - hw, uc - hw))
            edges.append((uc + hw, uc + hw))
        edges.append((half(za), half(zb)))
        c = col(za) if callable(col) else col
        for i in range(0, len(edges), 2):
            (ua0, ua1), (ub0, ub1) = edges[i], edges[i + 1]
            if ub0 - ua0 <= 1e-4:
                continue
            if border and zb <= z0 + border[0] + 1e-6:
                h, w, seg, ucuts, mask = border
                wz = lambda z: w * max(0.0, min(1.0, 1.0 - (z - z0) / h))
                ks = [ua0] + sorted(u for u in (ucuts or ()) if ua0 + 1e-3 < u < ub0 - 1e-3) + [ub0]
                f0 = lambda u: (u - ua0) / (ub0 - ua0)                   # the same split at the band's top edge
                for p0, p1 in zip(ks, ks[1:]):
                    q0, q1 = ua1 + (ub1 - ua1) * f0(p0), ua1 + (ub1 - ua1) * f0(p1)
                    for a0, b0, a1, b1 in _pieces(p0, p1, q0, q1, seg):
                        m = lambda u: 1.0 if mask is None or mask(u) else 0.0
                        oface(S, [pt(a0, za, 0), pt(b0, za, 0), pt(b1, zb, 0), pt(a1, zb, 0)], c, pat,
                              ws=[wz(za) * m(a0), wz(za) * m(b0), wz(zb) * m(b1), wz(zb) * m(a1)])
            else:
                quad(S, pt(ua0, za, 0), pt(ub0, za, 0), pt(ub1, zb, 0), pt(ua1, zb, 0), c, pat)


def lancet(S, W, pt, uc, hw, z0, zs, peak, depth, rng, sill=True, pane=True, back_col=None):
    """A deeply recessed lancet: a rectangular hole z0..zs+peak in the wall (see wall()), the pointed head's
    spandrels filled at the wall face, reveals, sloped soffits, a clean planar pane at the back (hb_window kind 1,
    a warm recessed night glow) and a crisp projecting sill."""
    za = zs + peak
    a0, b0, a1, b1 = pt(uc - hw, z0, 0), pt(uc + hw, z0, 0), pt(uc - hw, zs, 0), pt(uc + hw, zs, 0)
    A0, B0, A1, B1 = pt(uc - hw, z0, -depth), pt(uc + hw, z0, -depth), pt(uc - hw, zs, -depth), pt(uc + hw, zs, -depth)
    ap, Ap = pt(uc, za, 0), pt(uc, za, -depth)
    lt, rt = pt(uc - hw, za, 0), pt(uc + hw, za, 0)
    wc = C['lime']
    S.face([S.vert(p) for p in (a1, ap, lt)], wc, PT['ashlar'])      # the pointed head's spandrels
    S.face([S.vert(p) for p in (b1, rt, ap)], wc, PT['ashlar'])
    rv = C['reveal']
    quad(S, a0, A0, A1, a1, rv, PT['plain'])
    quad(S, B0, b0, b1, B1, rv, PT['plain'])
    quad(S, a0, b0, B0, A0, rv, PT['plain'])
    quad(S, A1, Ap, ap, a1, C['ashlar_dark'], PT['plain'])
    quad(S, Ap, B1, b1, ap, C['ashlar_dark'], PT['plain'])
    if pane:
        ids = [W.vert(p) for p in (A0, B0, B1, Ap, A1)]
        W.face(ids, (0.6 + 0.4 * rng.random(), 0.35 + 0.5 * rng.random(), 1.0), 0)
    else:
        ids = [S.vert(p) for p in (A0, B0, B1, Ap, A1)]
        S.face(ids, back_col or C['bengara'], PT['boards'])
    if sill:
        e = 0.26
        c0, c1, c2, c3 = pt(uc - hw - 0.3, z0 - 0.24, 0), pt(uc + hw + 0.3, z0 - 0.24, 0), pt(uc + hw + 0.3, z0, 0), pt(uc - hw - 0.3, z0, 0)
        D0, D1, D2, D3 = pt(uc - hw - 0.3, z0 - 0.24, e), pt(uc + hw + 0.3, z0 - 0.24, e), pt(uc + hw + 0.3, z0, e), pt(uc - hw - 0.3, z0, e)
        sc = C['lime_lit']
        quad(S, D0, D1, D2, D3, sc, PT['plain'])
        quad(S, D3, D2, c2, c3, sc, PT['plain'])
        quad(S, c0, D0, D3, c3, sc, PT['plain'])
        quad(S, D1, c1, c2, D2, sc, PT['plain'])


def eave(S, n, z_in, a_in, z_out, a_out, lift, thick, z_sof, a_sof, m=4, ext=0.07, ridges=True, tips=True,
         trim=0.0, flare=3.0, fillet=None):
    """A dark-slate setback eave on a regular n-gon (apothems a_*): a pitched slate skirt from the wall (z_in) down to
    a fascia (z_out) whose corners sweep up by `lift` and out by `ext` (the woodblock upturn; `flare` is the sweep's
    exponent - lower spreads the lift further along each side), a dark fascia, a flat soffit back to the bracket
    gallery (z_sof, a_sof), raised hip ridges on every corner and small gilt tips. trim > 0 runs a crisp warm
    #FFE7AB ridge strip along the whole eave edge: a band `trim` deep down the fascia's face (at most 60 % of it) and
    a ~2.5 x trim drip-edge band on the skirt's lip, so the silhouette step reads (>= 2 px at the 410 m Passage)
    against both an apricot dusk and a starry night. fillet = (height, projection) ends the fascia in a narrow
    gilt drip-fillet: a #FFE7AB catch-line on its top edge, a gilt (#D9AB4A, metal) face, a gilt-shadow drip."""
    kc = 1.0 / math.cos(math.pi / n)
    rot = math.pi / n

    def corner(k, a):
        ang = rot + TAU * k / n
        return Vector((a * kc * math.cos(ang), a * kc * math.sin(ang), 0.0))

    ins, outs, bots, sofs, ws = [], [], [], [], []
    for k in range(n):
        for j in range(m):
            s = j / m
            w = abs(2 * s - 1) ** flare
            pi_ = corner(k, a_in).lerp(corner(k + 1, a_in), s)
            po = corner(k, a_out).lerp(corner(k + 1, a_out), s) * (1 + ext * w)
            ps = corner(k, a_sof).lerp(corner(k + 1, a_sof), s)
            zo = z_out + lift * w
            ins.append(S.vert((pi_.x, pi_.y, z_in)))
            outs.append(S.vert((po.x, po.y, zo)))
            bots.append(S.vert((po.x, po.y, zo - thick * (1 - 0.3 * w))))
            sofs.append(S.vert((ps.x, ps.y, z_sof)))
            ws.append(w)
    N = len(ins)
    if trim > 0.0:
        # the trim splits the fascia (lip -> trim foot) and the skirt (lip -> drip band's inner edge)
        mids, lips = [], []
        for i in range(N):
            po, pi_ = S.v[outs[i]], S.v[ins[i]]
            mids.append(S.vert((po.x, po.y, po.z - min(trim, thick * 0.6))))
            lips.append(S.vert(tuple(po.lerp(pi_, min(0.35, 2.5 * trim / max((po - pi_).length, 1e-3))))))
    foot = bots
    if fillet:
        # the fillet: its top edge on the fascia (fts), its catch-line edge (fos) and drip (fbs) proud by fillet[1]
        fts, fos, fbs = [], [], []
        for i in range(N):
            pb = S.v[bots[i]]
            r = Vector((pb.x, pb.y, 0.0)).normalized() * fillet[1]
            fts.append(S.vert((pb.x, pb.y, pb.z + fillet[0])))
            fos.append(S.vert((pb.x + r.x, pb.y + r.y, pb.z + fillet[0])))
            fbs.append(S.vert((pb.x + r.x, pb.y + r.y, pb.z)))
        foot = fts
    for i in range(N):
        i2 = (i + 1) % N
        if fillet:
            S.face((fts[i], fos[i], fos[i2], fts[i2]), C['eave_trim'], PT['plain'])        # catch-line (up)
            S.face((fbs[i], fbs[i2], fos[i2], fos[i]), C['gilt'], PT['metal'])             # gilt face (out)
            S.face((bots[i], bots[i2], fbs[i2], fbs[i]), C['gilt_deep'], PT['metal'])      # drip (down)
        if trim > 0.0:
            S.face((lips[i], lips[i2], ins[i2], ins[i]), C['slate'], PT['slate'])
            S.face((outs[i], outs[i2], lips[i2], lips[i]), C['eave_trim'], PT['plain'])
            S.face((mids[i], mids[i2], outs[i2], outs[i]), C['eave_trim'], PT['plain'])
            S.face((foot[i], foot[i2], mids[i2], mids[i]), C['slate_dark'], PT['plain'])
        else:
            S.face((outs[i], outs[i2], ins[i2], ins[i]), C['slate'], PT['slate'])
            S.face((foot[i], foot[i2], outs[i2], outs[i]), C['slate_dark'], PT['plain'])
        S.face((sofs[i], sofs[i2], bots[i2], bots[i]), C['slate_dark'], PT['plain'])
    for k in range(n):
        i = k * m
        p0, p1 = S.v[ins[i]], S.v[outs[i]]
        rod(S, p0 + Vector((0, 0, 0.16)), p1 + Vector((0, 0, 0.12)), 0.2, C['slate'], segs=4, r2=0.15, smooth=False,
            pat=PT['slate'], twist=math.pi / 4)
        if tips:
            d = (p1 - p0)
            d.z = 0
            d.normalize()
            ngon_frustum(S, 4, p1.z + 0.05, p1.z + 0.75, 0.2, 0.02, C['gilt_rib'], PT['metal'],
                         cx=p1.x + d.x * 0.05, cy=p1.y + d.y * 0.05, top=False)


def bracket_gallery(S, n, z0, z1, a_band, a_out, per_side, half, soffit):
    """The Bengara bracket collar (z0..z1) under a setback eave: a red-ochre timber frieze band over a deep Bengara
    shadow course, with stepped corbel brackets (a dark lower block, a lacquered upper arm) whose arms rise to meet
    the eave soffit cleanly (soffit(u, a) -> z: its plane, upswept toward the corners)."""
    zd = z0 + 0.3 * (z1 - z0)
    ngf(S, n, z0, zd, a_band, a_band, C['bengara_deep'], PT['boards'], top=False)
    ngf(S, n, zd, z1, a_band, a_band, C['bengara'], PT['boards'], top=False)
    zm = z0 + 0.45 * (z1 - z0)
    mid = a_band + (a_out - a_band) * 0.3
    for k in range(n):
        a = TAU * k / n
        dv = Vector((math.cos(a), math.sin(a), 0)); tv = Vector((-math.sin(a), math.cos(a), 0))
        ax = (-tv, dv, Vector((0, 0, 1)))
        for i in range(per_side):
            u = -half + (2 * half) * (i + 0.5) / per_side
            box(S, dv * (a_band + (mid - a_band) / 2 + 0.05) + tv * u + Vector((0, 0, (z0 + zm) / 2 + 0.1)),
                (0.42, mid - a_band + 0.1, zm - z0 - 0.1), C['bengara_dark'], PT['boards'], axes=ax, skip=('-y',))
            # the upper arm: from the band out to a_out, its top on the soffit (+2 cm into it: no sliver of sky)
            P = lambda s, r, top: dv * r + tv * (u + 0.23 * s) + Vector((0, 0, soffit(u + 0.23 * s, r) + 0.02 if top else zm))
            c = C['bengara']
            oface(S, [P(-1, a_out, 0), P(1, a_out, 0), P(1, a_out, 1), P(-1, a_out, 1)], c, PT['boards'], nrm=dv)
            for s in (-1, 1):
                oface(S, [P(s, a_band, 0), P(s, a_out, 0), P(s, a_out, 1), P(s, a_band, 1)], c, PT['boards'], nrm=tv * s)
            oface(S, [P(-1, a_band, 0), P(1, a_band, 0), P(1, a_out, 0), P(-1, a_out, 0)], c, PT['boards'],
                  nrm=(0, 0, -1))


def pigna(S, x, y, z):
    """A bronze pigna (pine-cone) finial, the Mediterranean crown of a pier: a dark bronze plinth, a cone of
    hexagonal rings each turned half a facet so its zig-zag of up/down facets prints as overlapping scales (bronze lips over
    dark bronze shadows), a gilt tip."""
    ngon_frustum(S, 4, z, z + 0.14, 0.46, 0.42, C['bronze_dark'], PT['metal'], rot=math.pi / 4, cx=x, cy=y)
    n, z0 = 6, z + 0.14
    prof = [(0.2, 0.0), (0.44, 0.34), (0.36, 0.76), (0.15, 1.06)]
    rings = [[S.vert((x + r * math.cos(TAU * (k + 0.5 * i) / n), y + r * math.sin(TAU * (k + 0.5 * i) / n), z0 + h))
              for k in range(n)] for i, (r, h) in enumerate(prof)]
    for a, b in zip(rings, rings[1:]):
        for k in range(n):
            k2 = (k + 1) % n
            S.face((a[k], a[k2], b[k]), C['bronze'], PT['metal'])           # b[k] sits between a[k] and a[k + 1]
            S.face((b[k], a[k2], b[k2]), C['bronze_dark'], PT['metal'])
    tip = S.vert((x, y, z0 + 1.22))
    for k in range(n):
        S.face((rings[-1][k], rings[-1][(k + 1) % n], tip), C['gilt_rib'], PT['metal'])


# ------------------------------------------------------------------ the fortress courtyard plinth
def build_plinth(S, W, CE, rng):
    lit, lime, mid, shade, dark = C['lime_lit'], C['lime'], C['lime_mid'], C['lime_shade'], C['ashlar_dark']
    front = lambda dv: dv.y < -0.5
    # what stands on the plinth's joints: the turrets (base course faces at +-18.55 m, walls at ~18.9 m), the gate
    # pylons (|x| 5.1..8.9 m, the stair and its cheeks between). AO border corners inside them weigh 0.
    TB, TW, PY = TUR_C - TUR_H0 - 0.25, TUR_C - TUR_H0 + 0.12 * (DECK - 1.9) / 6.4, 8.9
    sides = lambda e, gate: (lambda dv: [(-e - 0.15, -e + 0.05), (-e + 0.05, -gate - 0.05), (-gate - 0.05, -gate + 0.25),
                                         (gate - 0.25, gate + 0.05), (gate + 0.05, e - 0.05), (e - 0.05, e + 0.15)]
                             if front(dv) else [(-e - 0.15, -e + 0.05), (-e + 0.05, e - 0.05), (e - 0.05, e + 0.15)])
    clear = lambda e, gate: (lambda u, fr: abs(u) <= e - 0.02 and (not fr or abs(u) >= gate + 0.02))
    # two-step krepis: the treads are AO borders against the next riser (the turrets' and the bastion's feet)
    sqf(S, 0.0, 0.5, 25.6, 25.55, shade, PT['ashlar'], top=False)
    hring(S, 4, 0.5, 25.0, 25.55, shade, PT['ashlar'])
    with ao_by_z(S, 0.5, 0.5):
        sqf(S, 0.5, 1.0, 25.0, 24.95, mid, PT['ashlar'], top=False)
    hring(S, 4, 1.0, BAS_H0 + 0.25, 24.95, mid, PT['ashlar'], spans=sides(TB, PY), seg=12.5,
          mask=lambda dv, u, r: clear(TB, PY)(u, front(dv)))
    hring(S, 4, 1.0, BAS_H0 + 0.25, 24.95, mid, PT['ashlar'], spans=lambda dv: [(-PY + 0.25, PY - 0.25)] if front(dv) else [],
          ao=False)                                                                    # under the stair and pylons
    # battered bastion: dark rusticated base course (its foot an AO border between turrets and pylons), warm ashlar
    # walls with two course bands, lit string course
    for k in range(4):
        d, t = face_frame(k)
        pt = lambda u, z, e, d=d, t=t: d * (BAS_H0 + 0.25 - 0.05 * (z - BAS_Z0) / 0.9 + e) + t * u + Vector((0, 0, z))
        dv = d
        vband(S, pt, BAS_Z0, BAS_Z0 + 0.9, dark, PT['ashlar'], spans=sides(TB, PY)(dv), seg=12.5,
              mask=lambda u, fr=front(dv): clear(TB, PY)(u, fr))
    quad(S, (-BAS_H0 - 0.2, -BAS_H0 - 0.2, BAS_Z0 + 0.9), (BAS_H0 + 0.2, -BAS_H0 - 0.2, BAS_Z0 + 0.9),
         (BAS_H0 + 0.2, BAS_H0 + 0.2, BAS_Z0 + 0.9), (-BAS_H0 - 0.2, BAS_H0 + 0.2, BAS_Z0 + 0.9), dark, PT['ashlar'])
    sqf(S, BAS_Z0 + 0.9, 3.6, bas_h(BAS_Z0 + 0.9), bas_h(3.6), mid, PT['ashlar'], top=False)
    sqf(S, 3.6, 3.85, bas_h(3.6) + 0.12, bas_h(3.85) + 0.12, lime, PT['plain'], top=True, bot=True)
    sqf(S, 3.85, 6.6, bas_h(3.85), bas_h(6.6), mid, PT['ashlar'], top=False)
    sqf(S, 6.6, DECK, bas_h(6.6) + 0.35, BAS_H1 + 0.35, lit, PT['plain'], top=False, bot=True)
    # courtyard deck: AO borders at the tier-1 socle's foot and along the parapet's courtyard face (between the
    # turrets and the gate pylons), plain paving between, the gate threshold, the ledge outside the parapet
    pav, cob = C['paving'], PT['cobble']
    SOC, PAR, PYD = T1_H0 + 0.95, BAS_H1 - 0.9, 8.7                  # socle foot, parapet face, pylon at the deck
    hring(S, 4, DECK, SOC, SOC + AO_H, pav, cob, spans=lambda dv: [(-1e9, -3.2), (3.2, 1e9)] if front(dv) else None,
          seg=6.0, mask=lambda dv, u, r: not front(dv) or abs(u) >= 3.25)       # (the processional band: |x| < 3.2)
    hring(S, 4, DECK, SOC + AO_H, PAR - AO_H, pav, cob, ao=False)
    hring(S, 4, DECK, PAR - AO_H, PAR - 0.01, pav, cob, w_in=0.0, w_out=0.85, spans=sides(TW, PYD), seg=13.0,
          mask=lambda dv, u, r: clear(TW, PYD)(u, front(dv)))
    g = PYD - 0.25
    quad(S, (-g, -BAS_H1 - 0.35, DECK), (g, -BAS_H1 - 0.35, DECK), (g, -PAR + AO_H, DECK), (-g, -PAR + AO_H, DECK),
         pav, cob)
    hring(S, 4, DECK, BAS_H1, BAS_H1 + 0.35, pav, cob, ao=False,
          spans=lambda dv: [(-1e9, -g), (g, 1e9)] if front(dv) else None)
    # processional paving bands (stopping short of the parapet's AO border)
    for x0, y0, x1, y1 in ((-3.2, -BAS_H1, 3.2, -12.6), (-PAR + AO_H + 0.05, -16.2, PAR - AO_H - 0.05, -15.0),
                           (-16.2, -PAR + AO_H + 0.05, -15.0, PAR - AO_H - 0.05),
                           (15.0, -PAR + AO_H + 0.05, 16.2, PAR - AO_H - 0.05),
                           (-PAR + AO_H + 0.05, 15.0, PAR - AO_H - 0.05, 16.2)):
        box2(S, x0, y0, DECK, x1, y1, DECK + 0.06, C['paving_band'], PT['plain'], skip=('-z',))
    # crenellated parapet (front split for the gate): both faces AO borders at the deck, coping and merlons over
    th, pz1 = 0.9, DECK + 1.3
    o = BAS_H1
    runs = [((-o, -o, -8.0, -o + th)), ((8.0, -o, o, -o + th)), ((-o, o - th, o, o)),
            ((-o, -o + th, -o + th, o - th)), ((o - th, -o + th, o, o - th))]
    for k in range(4):
        d, t = face_frame(k)
        for a, inward in ((o - th, True), (o, False)):
            pt = lambda u, z, e, d=d, t=t, a=a: d * (a + e) + t * u + Vector((0, 0, z))
            vband(S, pt, DECK, pz1, lime, PT['ashlar'], w0=0.85, spans=sides(TW, PYD)(d), seg=13.0,
                  mask=lambda u, fr=k == 0: clear(TW, PYD)(u, fr), inward=inward)
    for x0, y0, x1, y1 in runs:
        box2(S, x0 - 0.15, y0 - 0.15, pz1, x1 + 0.15, y1 + 0.15, pz1 + 0.3, lit, PT['plain'])
    zc = pz1 + 0.3
    for x0, y0, x1, y1 in runs:
        horiz = (x1 - x0) > (y1 - y0)
        L = (x1 - x0) if horiz else (y1 - y0)
        nm = max(1, int((L - 1.0) / 2.4))
        for i in range(nm):
            c = (i + 0.5) / nm
            if horiz:
                cx, cy = x0 + c * L, (y0 + y1) / 2
                if min(abs(cx - TUR_C), abs(cx + TUR_C)) < TUR_H1 + 0.9:
                    continue
                box2(S, cx - 0.65, y0 - 0.05, zc, cx + 0.65, y1 + 0.05, zc + 0.85, lime, PT['ashlar'], skip=('-z',))
            else:
                cx, cy = (x0 + x1) / 2, y0 + c * L
                if min(abs(cy - TUR_C), abs(cy + TUR_C)) < TUR_H1 + 0.9:
                    continue
                box2(S, x0 - 0.05, cy - 0.65, zc, x1 + 0.05, cy + 0.65, zc + 0.85, lime, PT['ashlar'], skip=('-z',))
    # arrow-slit embrasures on the bastion faces (dark, recessed)
    for k in range(4):
        d, t = face_frame(k)
        pt = lambda u, z, e, d=d, t=t: d * (bas_h(z) + e) + t * u + Vector((0, 0, z))
        for u in (-15.0, -10.0, 10.0, 15.0):
            if k == 0 and TIDE_U[0] - TIDE_FRAME - 0.3 <= u <= TIDE_U[1] + TIDE_FRAME + 0.3:
                continue                                # the Tide-Stone's tablet stands where these two would be
            a0, b0, a1, b1 = pt(u - 0.28, 4.3, 0.01), pt(u + 0.28, 4.3, 0.01), pt(u - 0.28, 6.1, 0.01), pt(u + 0.28, 6.1, 0.01)
            quad(S, a0, b0, b1, a1, C['slate_dark'], PT['plain'])
    # corner turrets with stone tripod braziers
    braziers = []
    for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        cx, cy = sx * TUR_C, sy * TUR_C
        sqf(S, KREPIS[-1][1], 1.9, TUR_H0 + 0.25, TUR_H0 + 0.2, dark, PT['ashlar'], top=True, cx=cx, cy=cy)
        sqf(S, 1.9, 8.3, TUR_H0, TUR_H0 - 0.12, mid, PT['ashlar'], top=False, cx=cx, cy=cy)
        sqf(S, 8.3, 8.65, TUR_H0 + 0.15, TUR_H0 + 0.15, lit, PT['plain'], top=True, bot=True, cx=cx, cy=cy)
        sqf(S, 8.65, TUR_Z1, TUR_H1, TUR_H1, lime, PT['ashlar'], top=True, cx=cx, cy=cy)
        sqf(S, TUR_Z1 - 0.1, TUR_Z1 + 0.15, TUR_H1 + 0.2, TUR_H1 + 0.2, lit, PT['plain'], top=True, bot=True, cx=cx, cy=cy)
        for qx in (-1, 1):
            for qy in (-1, 1):
                mx, my = cx + qx * (TUR_H1 - 0.35), cy + qy * (TUR_H1 - 0.35)
                box2(S, mx - 0.5, my - 0.5, TUR_Z1 + 0.15, mx + 0.5, my + 0.5, TUR_Z1 + 1.15, lime, PT['ashlar'], skip=('-z',))
                if (qx, qy) == (sx, sy):
                    pigna(S, mx, my, TUR_Z1 + 1.15)          # the bastion's outermost corners
        z = TUR_Z1 + 0.15
        # stone tripod brazier: octagonal socle, three splayed limestone legs, a dark bronze bowl, the coal bed
        # the socle stands on this turret's cap, under its tripod (not at the origin, buried in tier 1, which left the
        # legs' feet floating 0.45 m over the cap)
        ngf(S, 8, z, z + 0.45, 1.0, 0.9, lit, PT['plain'], cx=cx, cy=cy)
        zb = z + 1.9
        for i in range(3):
            a = TAU * i / 3 + (0.3 if sx > 0 else -0.3)
            rod(S, (cx + 0.75 * math.cos(a), cy + 0.75 * math.sin(a), z + 0.45),
                (cx + 0.95 * math.cos(a), cy + 0.95 * math.sin(a), zb + 0.1), 0.17, C['lime'], segs=4, r2=0.13,
                smooth=False)
        lathe(S, [(0.35, zb - 0.25), (0.9, zb), (1.25, zb + 0.55), (1.32, zb + 0.7)], C['bronze_dark'], PT['metal'],
              segs=8, cx=cx, cy=cy, cols=[C['bronze_dark'], C['bronze'], C['gilt_rib']])
        lathe(S, [(0.0, zb - 0.25), (0.35, zb - 0.25)], C['bronze_dark'], PT['metal'], segs=8, cx=cx, cy=cy)
        # coal bed (courtyard_embers, hb_emissive): a low dome inside the bowl
        ring = [CE.vert((cx + 1.2 * math.cos(TAU * k / 8), cy + 1.2 * math.sin(TAU * k / 8), zb + 0.55)) for k in range(8)]
        top = CE.vert((cx, cy, zb + 0.85))
        for k in range(8):
            CE.face((ring[k], ring[(k + 1) % 8], top), C['coal'], 0)
        braziers.append((cx, cy, zb + 0.75))
    return braziers


def build_tide_stone(S, T):
    """P3-B the Tide-Stone (Kaigan-ishi) on the seaward front bastion face: a bevelled limestone frame (tower mesh S: four
    returns to the wall, the dressed frame face, a 45-ish degree bevel sinking to the field) round a dressed field (T ->
    node tide_stone): a TIDE_SEGS quad strip, unjittered lime_lit, pattern plain, UV u = (x - u0) / (u1 - u0) (left ->
    right seen from the sea), glTF v = (z - z0) / (z1 - z0) (authored here as Blender V = 1 - v: the glTF exporter flips
    V, so the shipped TEXCOORD_0 reads v 0 at the foot = PSI 0). Every corner follows the bastion's batter (bas_h)."""
    d, t = face_frame(0)
    pt = lambda u, z, e: d * (bas_h(z) + e) + t * u + Vector((0, 0, z))
    (u0, u1), (z0, z1) = TIDE_U, TIDE_Z
    ef, es = TIDE_PROUD
    U0, U1, Z0, Z1 = u0 - TIDE_FRAME, u1 + TIDE_FRAME, z0 - TIDE_FRAME, z1 + TIDE_FRAME     # the tablet's outline
    B0, B1, Q0, Q1 = u0 - TIDE_BEVEL, u1 + TIDE_BEVEL, z0 - TIDE_BEVEL, z1 + TIDE_BEVEL     # the bevel's top edge
    out = d
    # the four returns from the wall to the frame face (a lit drip on top, a shaded underside)
    oface(S, [pt(U0, Z1, 0), pt(U1, Z1, 0), pt(U1, Z1, ef), pt(U0, Z1, ef)], C['lime_lit'], PT['plain'], nrm=(0, 0, 1))
    oface(S, [pt(U0, Z0, 0), pt(U1, Z0, 0), pt(U1, Z0, ef), pt(U0, Z0, ef)], C['lime_shade'], PT['plain'], nrm=(0, 0, -1))
    oface(S, [pt(U0, Z0, 0), pt(U0, Z1, 0), pt(U0, Z1, ef), pt(U0, Z0, ef)], C['lime'], PT['plain'], nrm=-t)
    oface(S, [pt(U1, Z0, 0), pt(U1, Z1, 0), pt(U1, Z1, ef), pt(U1, Z0, ef)], C['lime'], PT['plain'], nrm=t)
    # the dressed frame face (four mitred strips) and the bevel down to the field (four mitred strips)
    rim = lambda a0, a1, b0, b1, e: [pt(a0, b0, e), pt(a1, b0, e), pt(a1, b1, e), pt(a0, b1, e)]
    ring_out, ring_bev = rim(U0, U1, Z0, Z1, ef), rim(B0, B1, Q0, Q1, ef)
    ring_fld = rim(u0, u1, z0, z1, es)
    for i in range(4):
        j = (i + 1) % 4
        oface(S, [ring_out[i], ring_out[j], ring_bev[j], ring_bev[i]], C['lime_lit'], PT['plain'], nrm=out)
        oface(S, [ring_bev[i], ring_bev[j], ring_fld[j], ring_fld[i]], C['lime'] if i != 2 else C['lime_shade'],
              PT['plain'], nrm=out)
    # the field: the carved record's dressed face (unjittered, so no quad prints a step of its own)
    for i in range(TIDE_SEGS):
        a, b = i / TIDE_SEGS, (i + 1) / TIDE_SEGS
        ua, ub = u0 + (u1 - u0) * a, u0 + (u1 - u0) * b
        ids = [T.vert(tuple(p)) for p in (pt(ua, z0, es), pt(ub, z0, es), pt(ub, z1, es), pt(ua, z1, es))]
        T.face(ids, C['lime_lit'], PT['plain'], uv=[(a, 1.0), (b, 1.0), (b, 0.0), (a, 0.0)], jitter=0.0)


def blind_arch(S, pt, half, z0, z1, uc, hw, za, zs, depth, segs=6):
    """A wall face (pt, half as wall()) from z0 to z1 with a blind round arch sunk `depth` into it: jambs from za,
    the semicircular head springing at zs, a keyed voussoir crown. The recess (jambs, sill, intrados, back) is laid
    as AO border faces (w 1): the bake shades it as a sculpted niche, whatever its size."""
    zc = zs + hw
    wall(S, pt, half, z0, z1, [(uc, hw, za, zc)], C['lime'], PT['ashlar'])
    arc = [(uc + hw * math.cos(math.pi * j / segs), zs + hw * math.sin(math.pi * j / segs)) for j in range(segs + 1)]
    out = pt(uc, za, 1.0) - pt(uc, za, 0.0)
    for corner, js in (((uc + hw, zc), range(0, segs // 2)), ((uc - hw, zc), range(segs // 2, segs))):
        for j in js:                                                            # the head's spandrels
            oface(S, [pt(*arc[j], 0), pt(*arc[j + 1], 0), pt(*corner, 0)], C['lime'], PT['ashlar'], nrm=out)
    one = lambda n: [1.0] * n
    for j in range(segs):                                                       # intrados
        (u0, v0), (u1, v1) = arc[j], arc[j + 1]
        inward = pt(uc, zs, 0) - pt((u0 + u1) / 2, (v0 + v1) / 2, 0)
        oface(S, [pt(u0, v0, 0), pt(u1, v1, 0), pt(u1, v1, -depth), pt(u0, v0, -depth)], C['reveal'], PT['plain'],
              nrm=inward, ws=one(4))
    for s in (-1, 1):                                                           # jambs
        u = uc + s * hw
        oface(S, [pt(u, za, 0), pt(u, za, -depth), pt(u, zs, -depth), pt(u, zs, 0)], C['reveal'], PT['plain'],
              nrm=pt(uc, za, 0) - pt(u, za, 0), ws=one(4))
    oface(S, [pt(uc - hw, za, 0), pt(uc + hw, za, 0), pt(uc + hw, za, -depth), pt(uc - hw, za, -depth)],
          C['lime_lit'], PT['plain'], nrm=(0, 0, 1), ws=one(4))                 # sill
    back = [pt(uc - hw, za, -depth), pt(uc + hw, za, -depth)] + [pt(u, v, -depth) for u, v in arc]
    oface(S, back, C['lime_shade'], PT['ashlar'], nrm=out, ws=one(len(back)))
    kc = pt(uc, zc + 0.3, 0.06)                                                 # keystone, proud of the face
    box(S, kc, (0.5, 0.12, 0.7), C['lime_lit'], PT['plain'], axes=(Vector((1, 0, 0)), -out.normalized(), Vector((0, 0, 1))),
        skip=('+y',))


def build_stair_gate(S):
    """20-step grand stair from the causeway (y = STAIR_Y0, z = 0) to the deck, stepped cheek walls with newel
    pedestals, and a battered pylon gate with a cavetto cap over the threshold."""
    lit, lime, mid, dark = C['lime_lit'], C['lime'], C['lime_mid'], C['ashlar_dark']
    rise = DECK / STAIR_N
    X = STAIR_W - 0.01                      # 1 cm shy of the cheek walls: no tread corner inside them
    for i in range(STAIR_N):
        # riser + tread, AO borders: each tread darkens toward the next riser's foot, each riser toward its tread
        y0, z0, z1 = STAIR_Y0 + i * STAIR_RUN, i * rise, (i + 1) * rise
        y1 = y0 + STAIR_RUN if i < STAIR_N - 1 else -BAS_H1 - 0.35          # the last tread meets the deck's edge
        c, wr, wt = lit if i % 2 == 0 else lime, 0.8 if i else 0.0, 0.8 if i < STAIR_N - 1 else 0.0
        oface(S, [(-X, y0, z0), (X, y0, z0), (X, y0, z1), (-X, y0, z1)], c, PT['plain'], nrm=(0, -1, 0),
              ws=[wr, wr, 0.0, 0.0])
        oface(S, [(-X, y0, z1), (X, y0, z1), (X, y1, z1), (-X, y1, z1)], c, PT['plain'], nrm=(0, 0, 1),
              ws=[0.0, 0.0, wt, wt])
    # cheek walls: sloped prisms
    for sd in (-1, 1):
        xa, xb = sd * STAIR_W, sd * (STAIR_W + 1.2)
        x0, x1 = min(xa, xb), max(xa, xb)
        ya, yb = STAIR_Y0 - 0.4, STAIR_Y1
        za0, za1 = 1.0, DECK + 1.0
        P = lambda x, y, z: S.vert((x, y, z))
        v = {('b', 0, 0): P(x0, ya, 0), ('b', 1, 0): P(x1, ya, 0), ('b', 0, 1): P(x0, yb, 0), ('b', 1, 1): P(x1, yb, 0),
             ('t', 0, 0): P(x0, ya, za0), ('t', 1, 0): P(x1, ya, za0), ('t', 0, 1): P(x0, yb, za1), ('t', 1, 1): P(x1, yb, za1)}
        S.face((v['b', 0, 0], v['b', 1, 0], v['t', 1, 0], v['t', 0, 0]), mid, PT['ashlar'])        # front
        S.face((v['t', 0, 0], v['t', 1, 0], v['t', 1, 1], v['t', 0, 1]), lit, PT['plain'])         # sloped coping
        S.face((v['b', 1, 0], v['b', 1, 1], v['t', 1, 1], v['t', 1, 0]), mid, PT['ashlar'])        # +x side
        S.face((v['b', 0, 1], v['b', 0, 0], v['t', 0, 0], v['t', 0, 1]), mid, PT['ashlar'])        # -x side
        nx = sd * (STAIR_W + 0.6)
        box2(S, nx - 0.95, STAIR_Y0 - 1.3, 0, nx + 0.95, STAIR_Y0 + 0.6, 2.2, lime, PT['ashlar'], skip=('-z',))
        box2(S, nx - 1.1, STAIR_Y0 - 1.45, 2.2, nx + 1.1, STAIR_Y0 + 0.75, 2.5, lit, PT['plain'])
        ngf(S, 8, 2.5, 2.8, 0.55, 0.45, C['bronze_dark'], PT['metal'])
    # pylon gate
    for sd in (-1, 1):
        x0, x1 = sorted((sd * (STAIR_W + 1.2), sd * 8.8))
        cx = (x0 + x1) / 2
        hx, hy = (x1 - x0) / 2, 1.9
        corners = lambda z, b: [(cx - hx + b, -BAS_H1 - hy + b, z), (cx + hx - b, -BAS_H1 - hy + b, z),
                                (cx + hx - b, -BAS_H1 + hy - b, z), (cx - hx + b, -BAS_H1 + hy - b, z)]
        A = [S.vert(p) for p in corners(KREPIS[-1][1], -0.1)]
        B = [S.vert(p) for p in corners(12.4, 0.35)]
        for k in range(1, 4):
            k2 = (k + 1) % 4
            S.face((A[k], A[k2], B[k2], B[k]), lime, PT['ashlar'])
        # the pier's battered face to the causeway, a blind round arch sunk in it
        b = lambda z: -0.1 + 0.45 * (z - KREPIS[-1][1]) / (12.4 - KREPIS[-1][1])
        pt = lambda u, z, e: Vector((cx + u, -BAS_H1 - hy + b(z) - e, z))
        blind_arch(S, pt, lambda z: hx - b(z), KREPIS[-1][1], 12.4, 0.0, 0.85, 2.3, 7.35, 0.42)
        # torus roll + cavetto cap
        c0 = B
        c1 = [S.vert(p) for p in corners(12.75, -0.35)]
        c2 = [S.vert(p) for p in corners(13.05, -0.35)]
        for k in range(4):
            k2 = (k + 1) % 4
            S.face((c0[k], c0[k2], c1[k2], c1[k]), lit, PT['plain'])
            S.face((c1[k], c1[k2], c2[k2], c2[k]), lit, PT['plain'])
        S.face(c2, lit, PT['plain'])
    # lintel with a Bengara timber beam beneath
    box2(S, -STAIR_W - 1.6, -BAS_H1 - 1.3, 11.0, STAIR_W + 1.6, -BAS_H1 + 1.3, 12.2, lit, PT['plain'])
    box2(S, -STAIR_W - 1.25, -BAS_H1 - 0.9, 10.55, STAIR_W + 1.25, -BAS_H1 + 0.9, 11.0, C['bengara'], PT['boards'])


# ------------------------------------------------------------------ tier 1: battered square tower
def tier1(S, W, rng):
    lit, lime, mid = C['lime_lit'], C['lime'], C['lime_mid']
    # stepped socle on the deck: risers and treads AO borders down to the deck, the tower's foot on the top tread
    QC = T1_H0 - 1.95                                  # the quoins' reach along a face from its corner (long block)
    cut_q = lambda dv: [(-1e9, -QC), (-QC, QC), (QC, 1e9)]
    with ao_by_z(S, DECK, 0.5):
        sqf(S, DECK, DECK + 0.5, T1_H0 + 0.95, T1_H0 + 0.95, mid, PT['ashlar'], top=False)
    hring(S, 4, DECK + 0.5, T1_H0 + 0.45, T1_H0 + 0.95, mid, PT['ashlar'], seg=13.0)
    with ao_by_z(S, DECK + 0.5, 0.5):
        sqf(S, DECK + 0.5, T1_Z0, T1_H0 + 0.45, T1_H0 + 0.45, lime, PT['ashlar'], top=False)
    hring(S, 4, T1_Z0, T1_H0, T1_H0 + 0.45, lime, PT['ashlar'], spans=cut_q, seg=6.0)
    band = lambda z: C['lime_mid'] if z < T1_STRINGS[0] else C['lime'] if z < T1_STRINGS[1] else C['lime_lit']
    for k in range(4):
        pt = lambda u, z, e, k=k: (lambda d, t: d * (h1(z) + e) + t * u + Vector((0, 0, z)))(*face_frame(k))
        wins = []
        if k == 0:
            wins.append((0.0, 1.7, T1_Z0, 13.2 + 1.5, 'door'))
        else:
            wins.append((0.0, 0.55, 14.0, 17.4 + 0.8, 'w'))
        wins += [(-3.4, 0.5, 24.5, 28.6 + 0.75, 'w'), (3.4, 0.5, 24.5, 28.6 + 0.75, 'w')]
        wins += [(-3.0, 0.45, 37.4, 41.6 + 0.7, 'w'), (0.0, 0.5, 37.0, 42.2 + 0.8, 'w'), (3.0, 0.45, 37.4, 41.6 + 0.7, 'w')]
        holes = [(uc, hw, z0, z1) for uc, hw, z0, z1, _ in wins]
        wall(S, pt, h1, T1_Z0, T1_WALL_TOP, holes, band, PT['ashlar'], border=(AO_H, 1.0, 6.0, (-QC, QC), None))
        for uc, hw, z0, zt, kind in wins:
            if kind == 'door':
                lancet(S, W, pt, uc, hw, z0, 13.2, 1.5, 1.5, rng, sill=False, pane=False, back_col=C['bengara'])
            else:
                peak = 0.8 if hw >= 0.5 else 0.7
                lancet(S, W, pt, uc, hw, z0, zt - peak, peak, 0.85, rng)
        # portal surround on the front: antae, lintel with Bengara band, cavetto hood
        if k == 0:
            d, t = face_frame(0)
            ax = (t, -d, Vector((0, 0, 1)))
            for sd in (-1, 1):
                p0, p1 = pt(sd * 2.45, T1_Z0, 0.25), pt(sd * 2.45, 15.0, 0.25)
                up = (p1 - p0).normalized()
                box(S, (p0 + p1) / 2, (1.1, 0.7, (p1 - p0).length), lit, PT['plain'],
                    axes=(t, up.cross(t).normalized(), up), skip=('-z',))
            box(S, pt(0, 15.35, 0.35), (6.4, 0.9, 0.7), lit, PT['plain'], axes=ax)
            box(S, pt(0, 14.82, 0.25), (5.6, 0.6, 0.36), C['bengara'], PT['boards'], axes=ax, skip=('+z',))
            box(S, pt(0, 15.95, 0.55), (7.2, 1.3, 0.5), lit, PT['plain'], axes=ax)
            # entrance steps from the deck
            for i in range(2):
                box2(S, -2.6 + i * 0.25, -h1(T1_Z0) - 1.6 + i * 0.6, DECK + 0.5 * i, 2.6 - i * 0.25,
                     -h1(T1_Z0) - 0.4, DECK + 0.5 * (i + 1), lit, PT['plain'], skip=('-z', '+y'))
    # string courses following the batter, each over a chamfered bed moulding (a crisp shadow line beneath)
    for zs in T1_STRINGS:
        bed(S, 4, zs - 0.3, h1(zs - 0.3), zs, h1(zs) + 0.42)
        sqf(S, zs, zs + 0.45, h1(zs) + 0.42, h1(zs + 0.45) + 0.42, lit, PT['plain'], top=False)
        sqf(S, zs + 0.45, zs + 0.65, h1(zs + 0.45) + 0.42, h1(zs + 0.65) + 0.05, lit, PT['plain'], top=True)
    # alternating long/short quoins on the four corners (the long block swaps faces every course)
    zq, i, Q = T1_Z0, 0, 0.36
    while zq < T1_WALL_TOP - 0.2:
        z1 = min(zq + 2.2, T1_WALL_TOP)
        zm, dz = (zq + z1) / 2, z1 - zq - 0.08
        hm = h1(zm)
        Lx, Ly = (1.9, 1.25) if i % 2 == 0 else (1.25, 1.9)
        col = C['lime_lit'] if i % 2 == 0 else C['lime']
        for sx in (-1, 1):
            for sy in (-1, 1):
                box(S, (sx * (hm + Q - Lx / 2), sy * (hm + Q / 2), zm), (Lx, Q, dz), col, PT['plain'])
                box(S, (sx * (hm + Q / 2), sy * (hm - (Ly - Q) / 2), zm), (Q, Ly - Q, dz), col, PT['plain'])
        zq, i = z1, i + 1
    # stone cornice, the 1.35 m Bengara bracket collar, the square slate setback eave (0.72 m fascia, gilt fillet)
    hc = h1(T1_WALL_TOP)
    z0, z1 = T1_COLLAR
    sqf(S, T1_WALL_TOP, T1_WALL_TOP + 0.3, hc + 0.2, hc + 0.55, lit, PT['plain'], top=False, bot=True)
    sqf(S, T1_WALL_TOP + 0.3, z0, hc + 0.55, hc + 0.55, lit, PT['plain'], top=True)
    ab = hc + COLLAR_PROUD
    ev = dict(z_out=48.45, a_out=T1_EAVE_OUT, lift=1.45, thick=FASCIA, z_sof=z1, a_sof=ab, m=6, ext=0.1, flare=2.4)
    bracket_gallery(S, 4, z0, z1, ab, T1_GAL_OUT, 7, ab - 0.6, soffit_fn(4, **ev))
    sqf(S, z1, 49.5, T1_H1 + 0.05, T1_H1 + 0.05, C['slate_dark'], PT['plain'], top=True)
    eave(S, 4, 49.5, T1_H1 + 0.05, trim=0.26, fillet=FILLET, **ev)


# ------------------------------------------------------------------ tier 2: the octagonal drum
def tier2(S, W, rng):
    lit, lime = C['lime_lit'], C['lime']
    cos8, tan8 = math.cos(math.pi / 8), math.tan(math.pi / 8)
    apo = lambda z: r2(z) * cos8
    # plinth moulding (starts below the eave's inner edge so it seats into the slate); its tread, upper step and
    # tread are AO borders down to the drum's foot. The corner ribs' base blocks stand on the top tread: their
    # 0.7 m around each corner weighs 0 (no AO corner buried in a block).
    rib = apo(T2_Z0) * tan8 - 0.75
    ngf(S, 8, 49.2, 49.7, (T2_R0 + 0.6) * cos8, (T2_R0 + 0.6) * cos8, C['lime_mid'], PT['ashlar'], top=False)
    hring(S, 8, 49.7, (T2_R0 + 0.3) * cos8, (T2_R0 + 0.6) * cos8, C['lime_mid'], PT['ashlar'])
    with ao_by_z(S, 49.7, 0.3):
        ngf(S, 8, 49.7, T2_Z0, (T2_R0 + 0.3) * cos8, (T2_R0 + 0.3) * cos8, lit, PT['plain'], top=False)
    hring(S, 8, T2_Z0, apo(T2_Z0), (T2_R0 + 0.3) * cos8, lit, PT['plain'],
          spans=lambda dv: [(-1e9, -rib), (-rib, rib), (rib, 1e9)], mask=lambda dv, u, r: abs(u) <= rib + 0.05)
    for k in range(8):
        a = TAU * k / 8
        dv = Vector((math.cos(a), math.sin(a), 0)); tv = Vector((-math.sin(a), math.cos(a), 0))
        pt = lambda u, z, e, dv=dv, tv=tv: dv * (apo(z) + e) + tv * u + Vector((0, 0, z))
        half = lambda z: apo(z) * tan8
        wins = [(0.0, 0.48, 54.0, 59.2 + 0.75), (0.0, 0.42, 66.0, 70.4 + 0.65)]
        band = lambda z: C['lime'] if z < 62.5 else C['lime_lit']
        wall(S, pt, half, T2_Z0, T2_WALL_TOP, wins, band, PT['ashlar'],
             border=(AO_H, 1.0, None, (-rib, rib), lambda u: abs(u) <= rib + 0.05))
        for uc, hw, z0, zt in wins:
            peak = 0.75 if hw > 0.45 else 0.65
            lancet(S, W, pt, uc, hw, z0, zt - peak, peak, 0.75, rng)
    # articulated corner ribs, quoined: every other 2.2 m course a long block stands proud of the rib (the octagon's
    # answer to tier 1's alternating quoins), skipping the string course
    zs = 62.5
    for k in range(8):
        a = math.pi / 8 + TAU * k / 8
        dv = Vector((math.cos(a), math.sin(a), 0)); tv = Vector((-math.sin(a), math.cos(a), 0))
        p0, p1 = dv * (T2_R0 + 0.05) + Vector((0, 0, T2_Z0)), dv * (r2(T2_WALL_TOP) + 0.05) + Vector((0, 0, T2_WALL_TOP))
        up = (p1 - p0).normalized()
        ax = (tv, up.cross(tv).normalized(), up)
        if ax[0].cross(ax[1]).dot(ax[2]) < 0:
            ax = (-tv, ax[1], up)
        box(S, (p0 + p1) / 2, (1.0, 0.55, (p1 - p0).length), lit, PT['plain'], axes=ax, skip=('-z', '+z'))
        box(S, p0 + up * 0.45, (1.3, 0.8, 0.9), lime, PT['plain'], axes=ax, skip=('-z',))
        L = (p1 - p0).length
        for i in range(1, int((L - 0.9) / 2.2), 2):
            c0, c1 = 0.9 + 2.2 * i + 0.04, 0.9 + 2.2 * (i + 1) - 0.04
            if c1 > L - 0.3 or (c0 - 0.4 < zs + 0.6 - T2_Z0 and c1 + 0.1 > zs - T2_Z0):
                continue
            box(S, p0 + up * ((c0 + c1) / 2) - ax[1] * 0.06, (1.32, 0.55, c1 - c0), lime, PT['plain'], axes=ax,
                skip=('+y', '-z'))                                      # ax[1] points into the drum
    # string course over a chamfered bed moulding
    bed(S, 8, zs - 0.3, apo(zs - 0.3), zs, apo(zs) + 0.45)
    ngf(S, 8, zs, zs + 0.4, apo(zs) + 0.45, apo(zs) + 0.45, lit, PT['plain'], top=False)
    ngf(S, 8, zs + 0.4, zs + 0.6, apo(zs) + 0.45, apo(zs) + 0.1, lit, PT['plain'], top=True)
    # cornice, the 1.35 m Bengara bracket collar, the octagonal slate setback eave (0.72 m fascia, gilt fillet)
    ac = apo(T2_WALL_TOP)
    z0, z1 = T2_COLLAR
    ngf(S, 8, T2_WALL_TOP, T2_WALL_TOP + 0.25, ac + 0.15, ac + 0.5, lit, PT['plain'], top=False, bot=True)
    ngf(S, 8, T2_WALL_TOP + 0.25, z0, ac + 0.5, ac + 0.5, lit, PT['plain'], top=True)
    ab = ac + COLLAR_PROUD
    ev = dict(z_out=76.65, a_out=ac + T2_EAVE_REACH, lift=1.15, thick=FASCIA, z_sof=z1, a_sof=ab, m=3, ext=0.09,
              flare=2.4)
    bracket_gallery(S, 8, z0, z1, ab, ac + T2_GAL_REACH, 3, ab * tan8 - 0.6, soffit_fn(8, **ev))
    ngf(S, 8, z1, 77.6, 6.55, 6.55, C['slate_dark'], PT['plain'], top=True)
    eave(S, 8, 77.6, 6.55, trim=0.22, fillet=FILLET, **ev)


# ------------------------------------------------------------------ tier 3: the tholos lantern, cupola
def tier3(S, W, rng):
    lit, lime, mid = C['lime_lit'], C['lime'], C['lime_mid']
    n = 16
    cs = math.cos(math.pi / n)
    # podium: moulded base (its treads and upper step AO borders down to the podium's foot), lancet wall, cornice,
    # gallery floor (Z_GAL; an AO border along the parapet's foot) and a low parapet flush with the cornice
    apo = T3_R * cs
    ngf(S, n, 77.3, 78.0, (T3_R + 0.6) * cs, (T3_R + 0.6) * cs, mid, PT['ashlar'], top=False)
    hring(S, n, 78.0, (T3_R + 0.3) * cs, (T3_R + 0.6) * cs, mid, PT['ashlar'])
    with ao_by_z(S, 78.0, 0.4):
        ngf(S, n, 78.0, 78.4, (T3_R + 0.3) * cs, (T3_R + 0.3) * cs, lit, PT['plain'], top=False)
    hring(S, n, 78.4, apo, (T3_R + 0.3) * cs, lit, PT['plain'])
    for k in range(n):
        a = TAU * k / n
        dv = Vector((math.cos(a), math.sin(a), 0)); tv = Vector((-math.sin(a), math.cos(a), 0))
        pt = lambda u, z, e, dv=dv, tv=tv: dv * (apo + e) + tv * u + Vector((0, 0, z))
        half = lambda z: apo * math.tan(math.pi / n)
        wins = [(0.0, 0.36, 79.8, 82.4 + 0.5)] if k % 2 == 0 else []
        wall(S, pt, half, 78.4, 84.2, wins, lime, PT['ashlar'], border=(AO_H, 1.0, None, (), None))
        for uc, hw, z0, zt in wins:
            lancet(S, W, pt, uc, hw, z0, zt - 0.5, 0.5, 0.55, rng, sill=False)
    ngf(S, n, 84.2, 84.6, apo + 0.1, apo + 0.75, lit, PT['plain'], top=False, bot=True)
    ngf(S, n, 84.6, Z_GAL, apo + 0.75, apo + 0.75, lit, PT['plain'], top=False)
    hring(S, n, Z_GAL, apo + 0.35 - AO_H, apo + 0.35, lit, PT['plain'], w_in=0.0, w_out=1.0)
    k16 = [S.vert(((apo + 0.35 - AO_H) / cs * math.cos(math.pi / n + TAU * k / n),
                   (apo + 0.35 - AO_H) / cs * math.sin(math.pi / n + TAU * k / n), Z_GAL)) for k in range(n)]
    S.face(k16, lit, PT['plain'])
    v2.ngon_ring(S, n, Z_GAL, Z_GAL + 0.95, (apo + 0.75) / cs, (apo + 0.35) / cs, lime, PT['ashlar'], rot=math.pi / n, bot=False)
    v2.ngon_ring(S, n, Z_GAL + 0.95, Z_GAL + 1.15, (apo + 0.8) / cs, (apo + 0.25) / cs, lit, PT['plain'], rot=math.pi / n)
    # eight fluted limestone columns
    for k in range(8):
        a = TAU * (k + 0.5) / 8
        cx, cy = COL_R * math.cos(a), COL_R * math.sin(a)
        box2(S, cx - 0.66, cy - 0.66, Z_GAL, cx + 0.66, cy + 0.66, Z_GAL + 0.4, lit, PT['plain'], skip=('-z',))
        ngon_frustum(S, 8, Z_GAL + 0.4, Z_GAL + 0.62, 0.58, 0.47, lime, PT['plain'], cx=cx, cy=cy, top=False)
        z0, z1, nf = Z_GAL + 0.62, 92.4, 12
        A = [S.vert((cx + (0.46 if i % 2 == 0 else 0.4) * math.cos(TAU * i / nf), cy + (0.46 if i % 2 == 0 else 0.4) * math.sin(TAU * i / nf), z0)) for i in range(nf)]
        B = [S.vert((cx + (0.4 if i % 2 == 0 else 0.35) * math.cos(TAU * i / nf), cy + (0.4 if i % 2 == 0 else 0.35) * math.sin(TAU * i / nf), z1)) for i in range(nf)]
        for i in range(nf):
            i2 = (i + 1) % nf
            S.face((A[i], A[i2], B[i2], B[i]), lit if i % 2 == 0 else lime, PT['plain'])
        ngon_frustum(S, 8, z1, z1 + 0.14, 0.42, 0.42, C['gilt_rib'], PT['metal'], cx=cx, cy=cy, top=False)
        ngon_frustum(S, 8, z1 + 0.14, LAN_TOP - 0.3, 0.42, 0.66, lit, PT['plain'], cx=cx, cy=cy, top=False)
        box2(S, cx - 0.78, cy - 0.78, LAN_TOP - 0.3, cx + 0.78, cy + 0.78, LAN_TOP, lime, PT['plain'])
    # entablature + ceiling
    v2.ngon_ring(S, n, LAN_TOP, LAN_TOP + 0.6, 6.15, 4.75, lit, PT['plain'])
    v2.ngon_ring(S, n, LAN_TOP + 0.6, 94.1, 6.45, 4.75, lime, PT['plain'])
    disc_down(S, n, LAN_TOP + 0.02, 4.75, C['slate_dark'])
    # cupola: slate eave collar, dark vent ring (smoke_emitter), ribbed slate dome with gilt ribs
    ngf(S, 8, 94.1, 95.3, 4.55, 4.55, C['slate_dark'], PT['plain'], top=True)
    eave(S, 8, 95.3, 4.55, 94.6, 6.75, 0.5, 0.28, 94.1, 5.95, m=3, ext=0.06, trim=0.12)
    v2.ngon_ring(S, n, 95.3, 96.95, 3.15, 3.05, C['slate_dark'], PT['plain'], bot=False)
    for k in range(8):
        a = TAU * (k + 0.5) / 8
        cx, cy = 3.6 * math.cos(a), 3.6 * math.sin(a)
        tv = Vector((-math.sin(a), math.cos(a), 0)); dv = Vector((math.cos(a), math.sin(a), 0))
        box(S, (cx, cy, 96.12), (0.7, 0.75, 1.65), lime, PT['plain'], axes=(tv, -dv, Vector((0, 0, 1))), skip=('-z', '+z'))
    ngon_frustum(S, n, 96.95, DOME_Z0, 4.55, 4.55, C['gilt_rib'], PT['metal'], top=True, bot=True)
    prof = [(4.4, DOME_Z0), (4.25, 98.1), (3.7, 99.0), (2.7, 99.8), (1.4, 100.35), (0.7, 100.55)]
    lathe(S, prof, C['slate'], PT['slate'], segs=n)
    for k in range(8):
        a = TAU * k / 8
        dv = Vector((math.cos(a), math.sin(a), 0))
        pts = [Vector((r * math.cos(a), r * math.sin(a), z)) + dv * 0.08 + Vector((0, 0, 0.06)) for r, z in prof]
        for i, (p0, p1) in enumerate(zip(pts, pts[1:])):
            rod(S, p0, p1, 0.2 - 0.02 * i, C['gilt_rib'], segs=4, r2=0.18 - 0.02 * i, smooth=False, pat=PT['metal'],
                twist=math.pi / 4)
    lathe(S, [(0.6, 100.5), (0.95, 100.7), (0.85, 100.85), (0.95, STATUE_Z), (0.0, STATUE_Z)], C['gilt_rib'],
          PT['metal'], segs=8)
    # beacon brazier + pivot ring (v2's clearances for the turning mirror)
    ngon_frustum(S, 12, Z_GAL, Z_GAL + 0.4, 3.3, 3.1, C['bronze_dark'], PT['metal'])
    for k in range(3):
        a = TAU * k / 3
        rod(S, (1.8 * math.cos(a), 1.8 * math.sin(a), Z_GAL + 0.4), (1.1 * math.cos(a), 1.1 * math.sin(a), Z_GAL + 1.2),
            0.18, C['bronze'], segs=4, smooth=False, pat=PT['metal'])
    ngon_frustum(S, 12, Z_GAL + 1.0, Z_GAL + 2.0, 0.9, 2.1, C['bronze'], PT['metal'], top=False, bot=True)
    v2.ngon_ring(S, 12, Z_GAL + 2.0, Z_GAL + 2.22, 2.25, 1.9, C['gilt_rib'], PT['metal'])


# ------------------------------------------------------------------ the statue: navigator under the sun-wheel
def figure_navigator(M, z0):
    """Gilded navigator (Helios as pilot) with a steering oar, framed by an 8-spoke rayed Ptolemaic sun-wheel.
    The wheel's zenith ray tip is the statue's top (STATUE_TOP)."""
    g, gh, gd, br = C['gilt'], C['gilt_hi'], C['gilt_deep'], C['bronze_dark']
    met = PT['metal']
    ngon_frustum(M, 8, z0, z0 + 0.35, 1.35, 1.3, gd, met, rot=math.pi / 8, bot=False)
    ngon_frustum(M, 8, z0 + 0.35, z0 + 0.6, 1.15, 1.1, g, met, rot=math.pi / 8, bot=False)
    zb = z0 + 0.6
    # fluted robe, belt, torso, shoulders, head
    nf, zw = 12, zb + 2.7
    A = [M.vert(((0.8 if i % 2 == 0 else 0.7) * math.cos(TAU * i / nf), (0.8 if i % 2 == 0 else 0.7) * math.sin(TAU * i / nf), zb)) for i in range(nf)]
    B = [M.vert(((0.54 if i % 2 == 0 else 0.47) * math.cos(TAU * i / nf), (0.54 if i % 2 == 0 else 0.47) * math.sin(TAU * i / nf), zw)) for i in range(nf)]
    for i in range(nf):
        i2 = (i + 1) % nf
        M.face((A[i], A[i2], B[i2], B[i]), g if i % 2 == 0 else gd, met)
    ngon_frustum(M, 8, zw - 0.05, zw + 0.18, 0.58, 0.58, gh, met)
    sh = zw + 1.05
    ngon_frustum(M, 8, zw + 0.18, sh - 0.1, 0.52, 0.7, g, met, top=False)
    ngon_frustum(M, 8, sh - 0.1, sh + 0.2, 0.7, 0.32, g, met, top=False)
    rod(M, (-0.68, 0, sh), (0.68, 0, sh), 0.26, g, segs=6, cap=True, smooth=False, pat=met)
    rod(M, (0, 0, sh + 0.15), (0, 0, sh + 0.45), 0.17, g, segs=6, smooth=False, pat=met)
    hz = sh + 0.75
    lathe(M, [(0.22, hz - 0.32), (0.32, hz - 0.05), (0.33, hz + 0.15), (0.24, hz + 0.33), (0.0, hz + 0.42)], gh, met, segs=8)
    # right arm raised in salute toward the sea, left arm on the steering oar
    rs, re, rh = Vector((0.72, 0, sh)), Vector((0.95, -0.15, sh + 0.85)), Vector((1.0, -0.3, sh + 1.65))
    rod(M, rs, re, 0.2, g, segs=6, r2=0.17, smooth=False, pat=met)
    rod(M, re, rh, 0.17, g, segs=6, r2=0.13, smooth=False, pat=met)
    lathe(M, [(0.14, rh.z - 0.05), (0.2, rh.z + 0.12), (0.0, rh.z + 0.32)], gh, met, segs=6, cx=rh.x, cy=rh.y)
    ls, le, lh = Vector((-0.72, 0, sh)), Vector((-0.9, -0.12, sh - 0.85)), Vector((-0.98, -0.32, sh - 0.55))
    rod(M, ls, le, 0.2, g, segs=6, r2=0.17, smooth=False, pat=met)
    rod(M, le, lh, 0.17, g, segs=6, r2=0.14, smooth=False, pat=met)
    ox, oy = -1.02, -0.34
    rod(M, (ox, oy, zb + 1.2), (ox, oy, sh + 0.9), 0.075, gd, segs=4, smooth=False, pat=met)
    box(M, (ox, oy, zb + 0.65), (0.1, 0.42, 1.2), gd, met)
    # the sun-wheel (XZ plane, behind the figure): a deep rim, 8 spokes, 8 rays
    yc, zc = 0.42, STATUE_TOP - 2.1
    R, n = 1.6, 16

    def P(r, k, d):
        return (r * math.cos(TAU * k / n), yc + d, zc + r * math.sin(TAU * k / n))
    ri, dep = R - 0.2, 0.16
    for k in range(n):
        k2 = (k + 1) % n
        vo0, vo1, vo2, vo3 = (M.vert(P(R, k, -dep)), M.vert(P(R, k2, -dep)), M.vert(P(R, k2, dep)), M.vert(P(R, k, dep)))
        vi0, vi1, vi2, vi3 = (M.vert(P(ri, k, -dep)), M.vert(P(ri, k2, -dep)), M.vert(P(ri, k2, dep)), M.vert(P(ri, k, dep)))
        M.face((vo3, vo2, vo1, vo0), g, met)
        M.face((vi0, vi1, vi2, vi3), gd, met)
        M.face((vo0, vo1, vi1, vi0), gh, met)
        M.face((vi3, vi2, vo2, vo3), gd, met)
    hub = Vector((0, yc, zc))
    rod(M, hub - Vector((0, 0.16, 0)), hub + Vector((0, 0.16, 0)), 0.3, gh, segs=8, cap=True, smooth=False, pat=met)
    for k in range(8):
        a = TAU * k / 8 + math.pi / 2
        dv = Vector((math.cos(a), 0, math.sin(a)))
        rod(M, hub + dv * 0.28, hub + dv * (R - 0.15), 0.06, g, segs=4, smooth=False, pat=met)
        # ray: a flat triangular prism from the rim out to the tip; the zenith ray tip = STATUE_TOP
        tip = hub + dv * 2.1
        sv = Vector((-dv.z, 0, dv.x)) * 0.2
        base = hub + dv * R
        dy = Vector((0, 0.07, 0))
        f = [M.vert(p) for p in (base + sv - dy, base - sv - dy, tip - dy)]
        b = [M.vert(p) for p in (base + sv + dy, base - sv + dy, tip + dy)]
        M.face(f, gh, met)
        M.face(b[::-1], gh, met)
        for i in range(3):
            i2 = (i + 1) % 3
            M.face((f[i2], f[i], b[i], b[i2]), g, met)


def mirror_parts3():
    """The bronze mirror in the 'mirror' node's frame: v2's geometry and clearances (R 2.5 m), v3's palette."""
    D, F = v2.mirror_parts2()
    remap = {v2.P2['bronze']: C['bronze'], v2.P2['bronze_dark']: C['bronze_dark'], v2.P2['gilt2']: C['gilt_rib']}
    for f in F.f:
        for old, new in remap.items():
            if max(abs(a - b) for a, b in zip(f['col'], old)) < 0.05:
                f['col'] = new
                break
    return D, F


def build(coll=None):
    """Build the whole Pharos v3 under an empty 'pharos'. Returns (root, info)."""
    import random
    rng = random.Random(3)
    v2.ensure_pharos_materials()
    root = empty('pharos', (0, 0, 0), coll=coll)
    S, W, CE = MB(seed=111), MB(seed=112), MB(seed=113)
    counts = {}

    def mark(name):
        counts[name] = S.tris() - sum(counts.values())
    braziers = build_plinth(S, W, CE, rng); mark('plinth')
    build_stair_gate(S); mark('stair_gate')
    T = MB(seed=114)
    build_tide_stone(S, T); mark('tide_stone_frame')
    tier1(S, W, rng); mark('tier1')
    tier2(S, W, rng); mark('tier2')
    tier3(S, W, rng); mark('tier3')
    to_object(S, 'tower', 'hb_opaque', parent=root, coll=coll)
    to_object(W, 'tower_windows', 'hb_window', parent=root, coll=coll)
    to_object(CE, 'courtyard_embers', 'hb_emissive', parent=root, coll=coll)
    to_object(T, 'tide_stone', 'hb_opaque', parent=root, coll=coll)
    M = MB(seed=131)
    figure_navigator(M, STATUE_Z)
    to_object(M, 'statue', 'hb_opaque', parent=root, coll=coll)
    # fire core: the ember bed in the beacon brazier (hb_fire; the runtime adds the flames)
    Fm = MB(seed=141)
    zb = Z_GAL + 1.95
    nf = 12
    rim = [Fm.vert((1.9 * math.cos(TAU * k / nf), 1.9 * math.sin(TAU * k / nf), zb)) for k in range(nf)]
    mid = [Fm.vert((1.1 * math.cos(TAU * (k + 0.5) / nf), 1.2 * math.sin(TAU * (k + 0.5) / nf), zb + 0.55 + 0.2 * rng.random())) for k in range(nf)]
    top = Fm.vert((0, 0, zb + 0.95))
    for k in range(nf):
        k2 = (k + 1) % nf
        Fm.face([rim[k], rim[k2], mid[k]], C['ember'], 0)
        Fm.face([mid[k], rim[k2], mid[k2]], C['ember'], 0)
        Fm.face([mid[k], mid[k2], top], C['ember'], 0)
    to_object(Fm, 'fire_core', 'hb_fire', parent=root, coll=coll)
    mir = empty('mirror', (0, 0, MIRROR_Z), parent=root, coll=coll)
    D, F = mirror_parts3()
    to_object(D, 'mirror_disc', 'hb_mirror', parent=mir, coll=coll)
    to_object(F, 'mirror_frame', 'hb_opaque', parent=mir, coll=coll)
    empty('fire_emitter', (0, 0, zb + 0.6), parent=root, coll=coll)
    empty('lantern', (0, 0, FIRE_Z), parent=root, coll=coll)
    empty('smoke_emitter', (0, 0, SMOKE_Z), parent=root, coll=coll)
    empty('door', (0, -h1(T1_Z0) - 2.5, DECK), parent=root, coll=coll)
    empty('causeway_gate', (0, STAIR_Y0, 0.0), parent=root, coll=coll)
    for i, (bx, by, bz) in enumerate(braziers):
        empty(f'brazier_{i}', (bx, by, bz), parent=root, coll=coll)
    info = dict(Z_DECK=DECK, Z_T1TOP=T1_Z1, Z_T2TOP=T2_Z1, Z_GAL=Z_GAL, DOME_TOP=STATUE_Z, fire_z=FIRE_Z,
                mirror_z=MIRROR_Z, smoke_z=SMOKE_Z, plinth=BAS_H0 * 2, stair_foot=STAIR_Y0, version=VERSION)
    info.update({'tris_' + k: v for k, v in counts.items()})
    return root, info


def stats(root):
    return v1.stats(root)
