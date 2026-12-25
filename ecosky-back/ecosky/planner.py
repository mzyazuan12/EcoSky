"""Answering "what is the best way from A to B right now?"."""
import csv
import json
import time
from functools import lru_cache

import numpy as np

from . import agent, feeds, geo, hazards
from .performance import DATA, aircraft, fleet
from .route import FLIGHT_LEVELS, LEVELS_M, CannotFly, Route, co2

THUNDER = (95, 96, 99)  # WMO weather codes
STORM_ENERGY = 1000  # J/kg of CAPE, from which thunderstorms grow easily


@lru_cache(maxsize=1)
def airports():
    with open(DATA / "airports.csv", encoding="utf-8") as f:
        return {r["iata"]: {**r, "lat": float(r["lat"]), "lon": float(r["lon"]), "large": r["large"] == "1"} for r in csv.DictReader(f)}


@lru_cache(maxsize=1)
def measured():
    """What train/evaluate.py measured on days the agent never saw."""
    with open(DATA / "results.json") as f:
        return json.load(f)


def usual_plane(km):
    """A common type for a trip this long."""
    return "A320" if km < 4500 else "B789" if km < 11000 else "A359"


def plan(origin, destination, code=None, altitude_ft=None):
    """Fly the direct line, the agent's route and the exact optimum through the current forecast.

    `altitude_ft` is given for an aircraft already in the air.
    """
    km = float(geo.haversine(*origin, *destination))
    plane = aircraft(code or usual_plane(km))
    if plane is None:
        raise CannotFly(f"There is no fuel model for the type {code}")
    sky, now = feeds.sky.get(), time.time()
    try:
        warned = feeds.warnings.get()
    except feeds.FeedDown:
        warned = None
    in_air = altitude_ft is not None
    route = Route(plane, origin, destination, sky, now, hazards.blocker(warned or []), altitude_ft * 0.3048 if in_air else None)
    learned, best = agent.plan(route), route.optimum()
    # The agent is a guess that gets checked: if flying direct is cheaper, direct it is.
    chosen = "agent" if learned.cost.sum() < route.direct.cost.sum() else "direct"
    flown = {"direct": route.direct, "agent": learned, "optimum": best}
    pick = flown[chosen]
    return {
        "aircraft": plane.code, "aircraft_name": plane.name, "km": round(route.km), "in_air": in_air,
        "takeoff_kg": round(route.takeoff_kg) if route.takeoff_kg else None, "chosen": chosen,
        "payload_kg": round(route.payload_kg), "warnings_checked": warned is not None, "forecast_run": sky.run,
        "routes": {name: _describe(route, f) for name, f in flown.items()},
        "weather": _weather_along(route, pick),
    }


def _describe(route, f):
    return {
        "fuel_kg": round(f.fuel_kg), "co2_kg": round(co2(f.fuel_kg)), "minutes": round(f.minutes, 1), "km": round(f.km),
        "storm_km": round(f.storm_km), "contrail_km": round(f.contrail_km),
        "path": [[round(float(a), 3), round(float(b), 3), round(float(c) / 0.3048)] for a, b, c in route.path(f)],
        "wind_kt": [round(x) for x in _tailwinds(route, f)],
        "levels": [int(FLIGHT_LEVELS[k]) for k in f.level],
    }


def _tailwinds(route, f):
    """Knots of wind behind the aircraft on each stage, negative when it is ahead."""
    out = []
    for i, (j, j2) in enumerate(zip(f.lateral, f.lateral[1:])):
        turn, level = j2 - j + 2, f.level[i + 1]
        ground = route.dist[i, j, turn] * 1000 / route.seconds[i, j, turn, level]
        still = route.plane.mach * 20.0468 * np.sqrt(route.temp[i, j, level])
        out.append(float(ground - still) / 0.514444)
    return out


def _weather_along(route, f, stops=10):
    """Open-Meteo's forecast at ten places on the way, each for the hour the aircraft gets there."""
    i = np.linspace(0, len(route.lat) - 1, stops).round().astype(int)
    places = tuple((round(float(route.lat[k, f.lateral[k]]), 2), round(float(route.lon[k, f.lateral[k]]), 2)) for k in i)
    answer = feeds.forecast.get(places)
    if not answer or len(answer) != stops:
        return None
    out = []
    for (lat, lon), k, at in zip(places, i, answer):
        hours = at["hourly"]
        h = int(np.argmin(np.abs(np.array(hours["time"]) - route.clock[k])))
        cape, code = hours["cape"][h] or 0, hours["weather_code"][h] or 0
        out.append({"lat": lat, "lon": lon, "at": round(float(route.clock[k])), "cape": round(cape), "code": code,
                    "thunder": code in THUNDER or cape >= STORM_ENERGY})
    return out


def sky_map():
    """The jet stream, contrail air and storm cells on a two-degree grid, small enough to send to a browser."""
    from .weather import LEVELS_MB, contrail_persists
    sky, now = feeds.sky.get(), time.time()
    lat, lon = np.meshgrid(np.arange(90, -91, -2), np.arange(0, 360, 2), indexing="ij")
    air = sky.sample(lat, lon, np.full(lat.shape, 250.0), now)
    y, x = np.meshgrid(np.arange(90, -91, -1), np.arange(0, 360), indexing="ij")
    tops = sky.storm_top(y, x, now)
    knots = np.hypot(air[..., 0], air[..., 1]) / 0.514444
    peak = np.unravel_index(knots.argmax(), knots.shape)
    return {
        "rows": lat.shape[0], "columns": lat.shape[1], "run": sky.run, "pressure_mb": 250,
        "u": air[..., 0].round().astype(int).ravel().tolist(), "v": air[..., 1].round().astype(int).ravel().tolist(),
        "contrail": contrail_persists(air[..., 2], air[..., 3], 250).astype(int).ravel().tolist(),
        "storms": [[int(a), int((b + 180) % 360 - 180), int(t / 0.3048)] for a, b, t in zip(y[tops > 0], x[tops > 0], tops[tops > 0])],
        "peak": {"kt": round(float(knots[peak])), "lat": int(lat[peak]), "lon": int((lon[peak] + 180) % 360 - 180)},
    }


def types():
    return [{"code": p.code, "name": p.name} for p in sorted(fleet().values(), key=lambda p: p.name)]
