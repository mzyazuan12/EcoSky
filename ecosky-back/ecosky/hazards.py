"""Which places are inside a storm, turbulence, icing or ash warning."""
import numpy as np

from .geo import wrap_lon


def inside_area(area, lat, lon):
    """Ray casting. Longitudes are measured from the area's first corner, so the date line is no edge."""
    area = np.asarray(area, float)
    y, x = area[:, 0], wrap_lon(area[:, 1] - area[0, 1])
    px = wrap_lon(lon - area[0, 1])
    hit = np.zeros(np.shape(px), bool)
    near = (lat >= y.min()) & (lat <= y.max()) & (px >= x.min()) & (px <= x.max())
    if not near.any():
        return hit
    qy, qx = np.asarray(lat)[near], px[near]
    odd = np.zeros(qy.shape, bool)
    for y1, x1, y2, x2 in zip(y, x, np.roll(y, -1), np.roll(x, -1)):
        if y1 != y2:
            odd ^= ((y1 > qy) != (y2 > qy)) & (qx < (x2 - x1) * (qy - y1) / (y2 - y1) + x1)
    hit[near] = odd
    return hit


def blocker(warnings):
    """A test for Route: is this place, at this time and height, inside any warning?"""
    def blocked(lat, lon, clock, levels_m):
        out = np.zeros((*lat.shape, len(levels_m)), bool)
        feet = np.asarray(levels_m) / 0.3048
        for w in warnings:
            level = (feet >= w["base_ft"]) & (feet <= w["top_ft"])
            if level.any():
                out |= (inside_area(w["area"], lat, lon) & (clock < w["until"]))[..., None] & level
        return out
    return blocked


def warnings_at(warnings, lat, lon, alt_ft):
    """The warnings a single aircraft is inside right now."""
    lat, lon = np.array([lat], float), np.array([lon], float)
    return [w for w in warnings if w["base_ft"] <= alt_ft <= w["top_ft"] and inside_area(w["area"], lat, lon)[0]]
