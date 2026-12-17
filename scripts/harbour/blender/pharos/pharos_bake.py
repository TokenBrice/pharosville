"""E15 for the Pharos: ambient occlusion baked into the kit's vertex colour (COLOR_0 rgb), the island's method
(island/hb_export.py bake_ao) on the tower's opaque meshes only. COLOR_0 alpha (the pattern id) is preserved; the
windows, the fire, the mirror (it turns) and anything not hb_opaque are excluded. Zero runtime cost.

Cycles on the CPU by default: the GPU is shared with the real-GPU capture browser, and a ~20k-triangle bake is a
few seconds of CPU.

warm_safe(): the One Warm-Hue rule applied to the COLOR_0 the GLB stores (export.py runs it after the bake, before
its palette check).
"""
import bpy
import numpy as np


def bake_ao(objs, distance=5.0, samples=48, strength=0.65, device='CPU', max_area=8.0, max_edge=6.0, metal=0.5):
    """Multiply each object's 'Col' rgb by 1 - strength * (1 - occlusion) within `distance` m. Returns
    {name: mean occlusion}.

    Per-corner AO only reads where the mesh is dense enough to carry it: on a big flat polygon (a floor, a 30 m wall
    piece, a long reveal) the four corners' occlusion would be smeared across the whole face as blotches. So the
    sculpted scale gets the bake (figures, mouldings, dentils, quoins, columns, sills, the dome) and polygons over
    `max_area` m2 or with an edge over `max_edge` m keep their authored value (the colour ladder carries them).
    Metal (pattern 12: bronze, gilt) takes `metal` x the strength: it catches the light rather than holding shade.

    AO border faces (pharos_v3.py: the _PAINT corner attribute = 1 + w) are baked whatever their size, each corner's
    shade scaled by its weight w: full at a joint, faded to the authored colour (w = 0) at the strip's far edge, so a
    setback reads crisply grounded and the sunlit plane above it keeps its print colour. The attribute is removed."""
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = device
    if device == 'CPU':
        try:
            bpy.context.preferences.addons['cycles'].preferences.compute_device_type = 'NONE'
        except Exception:
            pass
    scene.cycles.samples = samples
    if scene.world is None:
        scene.world = bpy.data.worlds.new('bakeW')
    scene.world.light_settings.distance = distance
    out = {}
    for o in objs:
        me = o.data
        if not len(me.polygons):
            continue
        ao = me.color_attributes.new('AO', 'FLOAT_COLOR', 'CORNER')
        me.color_attributes.active_color = ao
        bpy.ops.object.select_all(action='DESELECT')
        o.select_set(True)
        bpy.context.view_layer.objects.active = o
        bpy.ops.object.bake(type='AO', target='VERTEX_COLORS', margin=0)
        n = len(me.loops)
        a = np.zeros(n * 4, np.float32)
        ao.data.foreach_get('color', a)
        a = a.reshape(-1, 4)
        c = np.zeros(n * 4, np.float32)
        col = me.color_attributes['Col']
        col.data.foreach_get('color', c)
        c = c.reshape(-1, 4)
        occ = np.clip(a[:, 0], 0, 1)
        if not occ.any():
            raise RuntimeError(f'AO bake returned nothing for {o.name}')
        bw = np.zeros(n, np.float32)
        if '_PAINT' in me.attributes:
            me.attributes['_PAINT'].data.foreach_get('value', bw)
        for poly in me.polygons:
            if bw[poly.loop_start] > 0.5:
                continue                                    # an AO border face: weighted below
            vs = [me.vertices[i].co for i in poly.vertices]
            edge = max((vs[i] - vs[i - 1]).length for i in range(len(vs)))
            if poly.area > max_area or edge > max_edge:
                occ[list(poly.loop_indices)] = 1.0
        border = bw > 0.5
        occ = np.where(border, 1.0 - (1.0 - occ) * np.clip(bw - 1.0, 0.0, 1.0), occ)
        k = np.where(np.abs(c[:, 3] * 16.0 - 12.0) < 0.25, strength * metal, strength)
        c[:, :3] *= (1.0 - k * (1.0 - occ))[:, None]
        col.data.foreach_set('color', c.ravel())
        me.color_attributes.remove(me.color_attributes['AO'])
        me.color_attributes.active_color = me.color_attributes['Col']
        if '_PAINT' in me.attributes:
            me.attributes.remove(me.attributes['_PAINT'])
        out[o.name] = round(float(occ.mean()), 3)
        out[o.name + '_border_faces'] = int(sum(1 for poly in me.polygons if border[poly.loop_start]))
    return out


# ------------------------------------------------------------------ the One Warm-Hue rule on the stored colours
def _srgb(lin):
    return np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(np.clip(lin, 0, 1), 1 / 2.4) - 0.055)


def _linear(s):
    return np.where(s <= 0.04045, s / 12.92, np.power((np.clip(s, 0, 1) + 0.055) / 1.055, 2.4))


def hsl(rgb):
    """sRGB [0, 1] rows -> (hue deg, HSL saturation, lightness, chroma), as woodblock-palette.ts hexToHsl."""
    mx, mn = rgb.max(1), rgb.min(1)
    d = mx - mn
    l = (mx + mn) / 2
    s = np.where(d < 1e-6, 0, d / np.maximum(1 - np.abs(2 * l - 1), 1e-9))
    r, g, b = rgb[:, 0], rgb[:, 1], rgb[:, 2]
    h = np.where(mx == r, np.mod((g - b) / np.maximum(d, 1e-9), 6),
                 np.where(mx == g, (b - r) / np.maximum(d, 1e-9) + 2, (r - g) / np.maximum(d, 1e-9) + 4))
    return np.mod(h * 60 + 360, 360), s, l, d


def in_warm_guard(rgb, smax=0.44):
    """woodblock-palette.ts inWarmHueGuard on sRGB rows: hue in [335, 360) U [0, 36), HSL S > smax, chroma >= 0.02."""
    h, s, _, d = hsl(rgb)
    return (d >= 0.02) & ((h >= 335) | (h < 36)) & (s > smax)


def _from_hsl(h, s, l):
    c = (1 - np.abs(2 * l - 1)) * s
    hp = h / 60.0
    x = c * (1 - np.abs(np.mod(hp, 2) - 1))
    z = np.zeros_like(h)
    k = np.floor(hp).astype(int) % 6
    r = np.choose(k, [c, x, z, z, x, c]); g = np.choose(k, [x, c, c, x, z, z]); b = np.choose(k, [z, z, x, c, c, x])
    m = l - c / 2
    return np.stack([r + m, g + m, b + m], 1)


def warm_safe(objs, skip=('hb_window',), smax=0.43):
    """The One Warm-Hue rule (woodblock-palette.ts inWarmHueGuard: a decorative warm pigment has H >= 36 deg or HSL
    S <= 0.44) on the colour every reader of the GLB sees. COLOR_0 rgb is snapped to the 8-bit linear value the meshopt
    export stores (gltf-transform quantizeColor 8: round(v * 255)), then any corner still inside the guard band
    (the Bengara red ochres at S ~0.44-0.45, and more so where the AO bake darkens them: the sRGB curve lifts a dark
    red's saturation) has its saturation lowered, hue and lightness kept (livery.ts scarletSafe), to at most smax,
    stepping down until the stored 8-bit value passes, rounded either way. Returns {mesh: corners changed}."""
    out = {}
    for o in objs:
        if o.type != 'MESH' or o.data.materials[0].name in skip or 'Col' not in o.data.color_attributes:
            continue
        col = o.data.color_attributes['Col']
        c = np.zeros(len(col.data) * 4, np.float32)
        col.data.foreach_get('color', c)
        c = c.reshape(-1, 4).astype(np.float64)
        q = np.round(np.clip(c[:, :3], 0, 1) * 255) / 255
        guard = lambda lin: in_warm_guard(_srgb(lin), smax) | in_warm_guard(np.round(_srgb(lin) * 255) / 255, smax)
        bad = np.nonzero(guard(q))[0]
        if len(bad):
            h, s, l, _ = hsl(_srgb(q[bad]))
            todo = np.ones(len(bad), bool)
            for step in range(int(smax * 100) + 2):
                st = np.maximum(np.minimum(s, smax) - 0.01 * step, 0.0)
                cand = np.round(np.clip(_linear(_from_hsl(h, st, l)), 0, 1) * 255) / 255
                ok = todo & ~guard(cand)
                q[bad[ok]] = cand[ok]
                todo &= ~ok
                if not todo.any():
                    break
            assert not todo.any(), f'{o.name}: {int(todo.sum())} corners stay inside the warm-hue guard'
        c[:, :3] = q
        col.data.foreach_set('color', c.astype(np.float32).ravel())
        out[o.name] = int(len(bad))
    return out
