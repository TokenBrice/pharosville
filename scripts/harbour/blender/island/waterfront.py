"""West Vagen, from the awning shops to the little pine court below the Ethereum stoa.

Blender-independent setting out. Angles decrease along the street. Each address
owns its seed, frontage and finish, so changing a shop cannot reroll the row.
"""
import math
from geom import add, from_uv, mul

# Existing terrace IDs, angle, radius, frontage, depth, floors, roof, plaster, awning dye.
# Leave the two freestanding market stalls (144 and 128 degrees) flanking the last pair.
EXPOSED_RETURNS = (0, 4, 7)
SHOPS = (
    (0, 166.8, 71.0, 5.5, 8.3, 2, 'hip',   'cream', 'ochre'),
    (1, 161.0, 71.1, 5.7, 8.5, 3, 'gable', 'ochre', 'madder'),
    (2, 155.2, 70.9, 5.5, 8.4, 2, 'gable', 'white', 'madder'),
    (3, 149.4, 71.2, 5.6, 8.1, 2, 'terrace', 'rose', 'ochre'),
    (4, 139.2, 71.2, 5.3, 8.0, 2, 'gable', 'cream', 'madder'),
    (5, 133.5, 71.1, 7.4, 8.6, 1, 'court', 'white', None),
)
HOUSES = (
    (7,  158.4, 86.8, 7.4, 8.2, 2, 'terrace', 'white', None),
    (8,  152.4, 86.6, 7.5, 8.4, 2, 'hip',   'cream', None),
    (9,  146.4, 86.9, 7.4, 8.3, 3, 'gable', 'rose',  None),
    (10, 140.4, 86.6, 7.5, 8.0, 3, 'hip',   'ochre', None),
    (11, 134.4, 86.5, 7.4, 7.8, 2, 'gable', 'cream', None),
    (12, 128.4, 86.6, 7.4, 8.2, 2, 'hip',   'white', None),
)


def parcels(center, rings):
    for band, row in enumerate((SHOPS, HOUSES)):
        for seed, angle, radius, w, d, floors, roof, wash, dye in row:
            a = math.radians(angle)
            radial = from_uv(math.cos(a), math.sin(a))
            yield dict(seed=seed, style='terrace', band=band, z=rings[band][2],
                       c=add(center, mul(radial, radius)), face=mul(radial, -1), w=w, d=d,
                       shop=bool(dye), street=dict(floors=floors, roof=roof, wash='wash_' + wash, dye=dye))


# Relative to the court floor plan, +y uphill. Stone extends into the grade.
COURT_Z = 1.32
PINE = (-1.8, -0.65)
STAIR_X = 1.25


def court_steps(front):
    """A broad bottom landing at the promenade, then six risers to the paving."""
    for i in range(7):
        y = front - (6 - i) * 0.37
        yield (STAIR_X - 1.55, y - (1.5 if i == 0 else 0.37), -0.32,
               STAIR_X + 1.55, y, 0.12 + i * (COURT_Z - 0.12) / 6)
