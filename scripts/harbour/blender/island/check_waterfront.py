"""Offline parcel QA. Run with python3, optionally passing a generated compose.json.
For mesh checks add -P check_waterfront.py after -P build_island.py in Blender
with -- --stages land,town (no export or render).
"""
import json
import math
from pathlib import Path
import sys
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import terrain
import waterfront as street
from geom import add, dot, length, mul, perp, rect, sub


def check_plan(cj=None):
    center = terrain.from_uv(*terrain.CT)
    lots = list(street.parcels(center, terrain.RINGS))
    assert lots == list(street.parcels(center, terrain.RINGS))
    assert len({l['seed'] for l in lots}) == len(lots)
    with patch.object(street, 'SHOPS', street.SHOPS[1:]):
        assert list(street.parcels(center, terrain.RINGS)) == lots[1:], 'neighbouring parcels moved'
    if cj:
        assert json.loads(json.dumps(lots)) == [l for l in cj['lots'] if 'street' in l]
        terrain.init(cj['coast'], {q['name']: q['line'] for q in cj['quays']}, cj['beaches'])
        terrain.set_flats(cj['flats'])
        terrain.set_pads(cj['civic'])
        terrain.set_lots(cj['lots'])

    def ground(q):
        if cj:
            return terrain.height(*q)
        return terrain.town_step(*terrain.to_uv(*q))[0]

    court, = [l for l in lots if l['street']['roof'] == 'court']
    steps = list(street.court_steps(-court['d'] / 2))
    landing = -court['d'] / 2 - steps[0][1]
    for i, l in enumerate(lots):
        # The front includes poles, treads or the court landing. Keep the promenade
        # and the full 3.2 m upper lane clear. Eaves must miss the retaining wall.
        front = length(sub(l['c'], center)) - l['d'] / 2
        projection = 3.6 if l['shop'] else landing if l is court else 1.4
        band = l['band']
        assert front - projection >= terrain.RINGS[band][0] + (3.4 if band else 5.0), l
        corners = rect(l['c'], l['face'], l['d'], l['w'])
        assert max(length(sub(q, center)) for q in corners) + 0.42 < terrain.RINGS[band + 1][0] - 1.0, l
        for q in [l['c'], *corners]:
            assert abs(ground(q) - l['z']) < 0.1, (l['seed'], q)
        for other in lots[i + 1:]:
            # Reserve both plinths and, at equal storey counts, both overhangs.
            gap = 0.8 if l['street']['floors'] == other['street']['floors'] else 0.16
            axes = (l['face'], perp(l['face']), other['face'], perp(other['face']))
            pts = rect(other['c'], other['face'], other['d'], other['w'])
            assert any(max(dot(q, u) for q in corners) + gap < min(dot(q, u) for q in pts)
                       for axis in axes for u in (axis, mul(axis, -1))), (l['seed'], other['seed'])

    assert steps[0][4] - steps[0][1] >= 1.5 and steps[0][5] < 0.2
    for a, b in zip(steps, steps[1:]):
        assert math.isclose(a[4], b[1]) and 0 < b[5] - a[5] <= 0.21
    assert math.isclose(steps[-1][5], street.COURT_Z) and steps[-1][4] == -court['d'] / 2
    for x0, y0, z0, x1, y1, z1 in steps:
        assert x1 - x0 >= 3 and y1 - y0 >= 0.35 and x1 < court['w'] / 2 - 0.45
        assert street.PINE[0] + 0.9 < x0
        for x in (x0, x1):
            q = add(court['c'], add(mul(perp(court['face']), x), mul(court['face'], -y0)))
            assert z0 < ground(q) - court['z'] < z1
    print('Waterfront parcels, walkways and contacts OK')
    return lots, court


def check_mesh(lots, court):
    import bpy
    from mathutils import Vector
    objects = bpy.data.objects
    # Each lit pane counted by collect_windows must survive the exporter view cull.
    view = Vector((0.594, -0.594, 0.545))
    for lot in lots:
        glass = objects[f"terrace_{lot['seed']:03d}_glass"]
        assert glass.data.materials[0].name == 'M_window'
        colors = glass.data.color_attributes['Col'].data
        lit = [p for p in glass.data.polygons if colors[p.loop_start].color[0] > 0.3]
        assert lit and all((glass.matrix_world.to_3x3() @ p.normal).dot(view) > -0.45 for p in lit)
    paving = objects[f"terrace_{court['seed']:03d}_kit"]
    for _, y0, _, _, y1, z in street.court_steps(-court['d'] / 2):
        hit, pt, _, _ = paving.ray_cast((street.STAIR_X, (y0 + y1) / 2, 2), (0, 0, -1))
        assert hit and abs(pt.z - z) < 0.001
    # Nothing breaks the walk from the stair head across the paving to the door.
    for y in (-3.8, -2.3, -0.8, 0.7, 1.3):
        hit, pt, _, _ = paving.ray_cast((street.STAIR_X, y, 3.5), (0, 0, -1))
        assert hit and abs(pt.z - street.COURT_Z) < 0.001
    supports = objects['waterfront_supports_kit']
    for name in ('terrace_walls', 'town_lanes'):
        for face in objects[name].data.polygons:
            c = face.center
            _, angle = terrain.town_polar(*terrain.to_uv(c.x, c.y))
            if face.normal.z < -0.99 and 120 < angle < 156 and c.z - terrain.height(c.x, c.y) > 0.2:
                hit, pt, _, _ = supports.ray_cast(c + Vector((0, 0, 0.15)), (0, 0, -1))
                assert hit and pt.z >= c.z, (name, c)
    print('Waterfront panes, treads and retaining spans OK')


if __name__ == '__main__':
    if 'bpy' in sys.modules:
        path = Path(__file__).resolve().parents[4] / 'outputs/harbour/island/compose.json'
        check_mesh(*check_plan(json.loads(path.read_text())))
    else:
        check_plan(json.loads(Path(sys.argv[1]).read_text()) if len(sys.argv) > 1 else None)
