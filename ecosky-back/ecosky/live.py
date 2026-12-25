"""Turning raw positions into what EcoSky shows: who is flying, how much they burn, what they fly into."""
import threading
import time

import numpy as np

from . import feeds, geo, hazards, planner
from .performance import CO2_PER_KG, aircraft, pressure, sound_speed
from .weather import contrail_persists

KNOT = 0.514444
EMERGENCY = {"7500": "hijack", "7600": "radio failure", "7700": "emergency"}
# OpenSky's columns
HEX, CALLSIGN, COUNTRY, SEEN, LON, LAT, BARO_ALT, GROUND, SPEED, TRACK, CLIMB, SQUAWK, GEO_ALT = 0, 1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 14, 13


def typical_mass(plane):
    """Around the middle of an average flight: normal load and a third of the fuel it could lift."""
    dry = plane.oew + plane.payload
    return dry + 0.35 * (plane.mtow - dry)


def air_at(sky, lat, lon, alt_m, now):
    return sky.sample(lat, lon, np.maximum(pressure(alt_m) / 100, 150), now)


def burn_rate(codes, alt_m, speed, course, climb, air):
    """Fuel flow in kg/s for each aircraft, NaN where its type has no fuel model or its report can't be true."""
    c = np.radians(course)
    true_speed = np.hypot(speed * np.sin(c) - air[:, 0], speed * np.cos(c) - air[:, 1])
    mach = np.clip(true_speed / sound_speed(air[:, 2]), 0.01, 0.9)
    out = np.full(len(codes), np.nan)
    for code in np.unique(codes):
        plane = aircraft(str(code))
        if plane:
            k = codes == code
            mass, height = typical_mass(plane), np.maximum(alt_m[k], 0)
            flow = plane.fuel_flow(mass, height, mach[k], air[k, 2], np.clip(climb[k], -15, 15))
            out[k] = np.where(plane.can_fly(mass, height, mach[k]), flow, np.nan)
    return out


class Snapshot:
    """Every airborne aircraft at one moment, with what EcoSky worked out about each."""

    def __init__(self, raw, at):
        rows = [s for s in raw["states"] if s[LAT] is not None and s[LON] is not None]
        up = [s for s in rows if not s[GROUND] and s[SPEED] is not None and s[TRACK] is not None]
        self.at, self.on_ground = at, sum(bool(s[GROUND]) for s in rows)

        def number(i, default=0.0):
            return np.array([default if s[i] is None else s[i] for s in up], float)

        self.hex = np.array([s[HEX] for s in up])
        self.callsign = np.array([(s[CALLSIGN] or "").strip() for s in up])
        self.country = np.array([s[COUNTRY] or "" for s in up])
        self.squawk = np.array([s[SQUAWK] or "" for s in up])
        self.lat, self.lon, self.seen = number(LAT), number(LON), number(SEEN)
        self.alt = np.where(np.isnan(number(BARO_ALT, np.nan)), number(GEO_ALT), number(BARO_ALT))
        self.speed, self.track, self.climb = number(SPEED), number(TRACK), number(CLIMB)
        self.whole = True
        self.type, self.reg = self._types()
        self.enrich()

    def _types(self):
        blank = np.full(len(self.hex), "", "U10")
        try:
            db = feeds.types.get(wait=False)
        except feeds.FeedDown:
            self.whole = False
            return blank, blank
        ids = np.array([int(h, 16) for h in self.hex], np.uint32)
        k = np.clip(np.searchsorted(db["hex"], ids), 0, len(db["hex"]) - 1)
        known = db["hex"][k] == ids
        return np.where(known, db["type"][k], ""), np.where(known, db["reg"][k], "")

    def enrich(self):
        n = len(self.hex)
        self.fuel, self.contrail, self.danger = np.full(n, np.nan), np.zeros(n, bool), np.zeros(n, bool)
        try:
            sky = feeds.sky.get(wait=False)
            air = air_at(sky, self.lat, self.lon, self.alt, self.at)
            self.fuel = burn_rate(self.type, self.alt, self.speed, self.track, self.climb, air)
            cruising = self.alt > 7000
            self.contrail = cruising & contrail_persists(air[:, 2], air[:, 3], pressure(self.alt) / 100)
            self.danger = sky.storm_top(self.lat, self.lon, self.at) > np.maximum(self.alt, 3000)
        except feeds.FeedDown:
            self.whole = False
        try:
            feet = self.alt / 0.3048
            for w in feeds.in_force():
                self.danger |= (feet >= w["base_ft"]) & (feet <= w["top_ft"]) & hazards.inside_area(w["area"], self.lat, self.lon)
        except feeds.FeedDown:
            pass

    def table(self):
        """Columns, which are far smaller to send than one object per aircraft."""
        return {
            "at": self.at,
            "every_s": feeds.states.every,
            "whole": self.whole,  # false while the wind or the aircraft types are still loading
            "hex": self.hex.tolist(), "callsign": self.callsign.tolist(), "country": self.country.tolist(),
            "type": self.type.tolist(), "reg": self.reg.tolist(), "squawk": self.squawk.tolist(),
            "lat": self.lat.round(3).tolist(), "lon": self.lon.round(3).tolist(),
            "alt_ft": (self.alt / 0.3048).round(-2).astype(int).tolist(),
            "speed_kt": (self.speed / KNOT).round().astype(int).tolist(),
            "track": self.track.round().astype(int).tolist(),
            "climb_fpm": (self.climb / 0.3048 * 60).round(-1).astype(int).tolist(),
            "fuel_kg_h": [None if np.isnan(f) else round(f * 3600) for f in self.fuel],
            "contrail": np.flatnonzero(self.contrail).tolist(), "danger": np.flatnonzero(self.danger).tolist(),
            "summary": self.summary(),
        }

    def summary(self):
        known = ~np.isnan(self.fuel)
        fuel = float(self.fuel[known].sum())

        def most(values, count=12):
            names, counts = np.unique(values[values != ""], return_counts=True)
            order = np.argsort(-counts)[:count]
            return [[str(names[i]), int(counts[i])] for i in order]

        feet = self.alt / 0.3048
        return {
            "airborne": len(self.hex), "on_ground": self.on_ground,
            "modelled": int(known.sum()), "fuel_kg_s": round(fuel, 1), "co2_t_h": round(fuel * CO2_PER_KG * 3.6),
            "contrails": int(self.contrail.sum()), "in_danger": int(self.danger.sum()),
            "km_per_s": round(float(self.speed.sum()) / 1000, 1),
            "by_type": most(self.type), "by_country": most(self.country),
            "by_height": [[f"{a}", int(((feet >= a * 1000) & (feet < (a + 5) * 1000)).sum())] for a in range(0, 50, 5)],
            "emergencies": [{"hex": str(self.hex[i]), "callsign": str(self.callsign[i]), "what": EMERGENCY[str(self.squawk[i])]}
                            for i in range(len(self.hex)) if str(self.squawk[i]) in EMERGENCY],
        }


_latest, _building = None, threading.Lock()


def snapshot():
    """The current snapshot, rebuilt only when a source it depends on has changed."""
    global _latest
    raw = feeds.states.get()
    key = (feeds.states.at, feeds.sky.at, feeds.warnings.at, feeds.types.at)
    if _latest is None or _latest[0] != key:
        with _building:
            if _latest is None or _latest[0] != key:
                snap = Snapshot(raw, feeds.states.at)
                # Building may itself have loaded a source for the first time.
                key = (feeds.states.at, feeds.sky.at, feeds.warnings.at, feeds.types.at)
                _latest = (key, snap)
    return _latest[1]


def nearby(lat, lon, nm):
    """Second-by-second positions around one place, for when someone looks closely."""
    seen = feeds.area.get(round(lat, 1), round(lon, 1), int(min(max(nm, 25), 250)))
    if seen is None:
        raise feeds.FeedDown("adsb.lol did not answer")
    return [
        {"hex": a["hex"], "callsign": (a.get("flight") or "").strip(), "type": a.get("t", ""), "reg": a.get("r", ""),
         "lat": a["lat"], "lon": a["lon"], "alt_ft": a["alt_baro"], "speed_kt": round(a["gs"]), "track": round(a.get("track", 0)),
         "climb_fpm": a.get("baro_rate", 0), "at": a["at"]}
        for a in seen if "lat" in a and "gs" in a and isinstance(a.get("alt_baro"), (int, float)) and not a["hex"].startswith("~")
    ]


def flight(hex_id):
    """Everything known about one aircraft."""
    snap = snapshot()
    k = np.flatnonzero(snap.hex == hex_id)
    live = feeds.transponder.get(hex_id) or {}
    if not len(k) and "lat" not in live:
        return None
    i = k[0] if len(k) else None

    def pick(name, column, factor=1.0):
        value = live.get(name)
        return value if isinstance(value, (int, float)) else (float(column[i]) * factor if i is not None else 0.0)

    if "lat" in live:
        lat, lon, at = live["lat"], live["lon"], live["at"]
    else:
        lat, lon, at = float(snap.lat[i]), float(snap.lon[i]), float(snap.seen[i])
    alt_ft = 0.0 if live.get("alt_baro") == "ground" else pick("alt_baro", snap.alt, 1 / 0.3048)
    speed_kt, course = pick("gs", snap.speed, 1 / KNOT), pick("track", snap.track)
    climb_fpm = pick("baro_rate", snap.climb, 60 / 0.3048)
    code = live.get("t") or (str(snap.type[i]) if i is not None else "")
    callsign = (live.get("flight") or (str(snap.callsign[i]) if i is not None else "")).strip()
    info = feeds.aircraft_info.get(hex_id) or {}
    plane = aircraft(code)
    out = {
        "hex": hex_id, "callsign": callsign, "type": code, "type_name": plane.name if plane else info.get("type"),
        "reg": live.get("r") or info.get("registration") or (str(snap.reg[i]) if i is not None else ""),
        "operator": info.get("registered_owner"), "country": str(snap.country[i]) if i is not None else info.get("registered_owner_country_name"),
        "lat": lat, "lon": lon, "at": at, "alt_ft": round(alt_ft), "speed_kt": round(speed_kt), "track": round(course, 1),
        "climb_fpm": round(climb_fpm), "squawk": live.get("squawk") or (str(snap.squawk[i]) if i is not None else ""),
        "mach": live.get("mach"), "airspeed_kt": live.get("tas"), "selected_alt_ft": live.get("nav_altitude_mcp"),
        "source": "transponder" if live else "snapshot",
    }
    out["emergency"] = EMERGENCY.get(out["squawk"])
    out.update(_air_around(lat, lon, alt_ft, speed_kt, course, climb_fpm, code, live))
    path = [p for p in feeds.track.get(hex_id) or [] if p[1] is not None and p[2] is not None]
    out["took_off_from"] = _takeoff(path)
    out["route"] = _route(callsign, lat, lon, speed_kt, out["took_off_from"])
    out["flown"] = [[p[1], p[2], round((p[3] or 0) / 0.3048)] for p in path]
    out["burnt_kg"] = _burnt(plane, path)
    return out


def _air_around(lat, lon, alt_ft, speed_kt, course, climb_fpm, code, live):
    out = {"wind_kt": live.get("ws"), "wind_from": live.get("wd"), "temp_c": live.get("oat"),
           "fuel_kg_h": None, "co2_kg_h": None, "contrail": None, "warnings": []}
    try:
        air = air_at(feeds.sky.get(wait=False), [lat], [lon], np.array([alt_ft * 0.3048]), time.time())
    except feeds.FeedDown:
        return out
    if out["wind_kt"] is None and alt_ft > 25000:
        out["wind_kt"] = round(float(np.hypot(air[0, 0], air[0, 1])) / KNOT)
        out["wind_from"] = round(float(np.degrees(np.arctan2(-air[0, 0], -air[0, 1])) % 360))
        out["temp_c"] = round(float(air[0, 2]) - 273.15)
    if alt_ft > 0:
        fuel = burn_rate(np.array([code]), np.array([alt_ft * 0.3048]), np.array([speed_kt * KNOT]), np.array([course]),
                         np.array([climb_fpm * 0.3048 / 60]), air)[0]
        if not np.isnan(fuel):
            out["fuel_kg_h"], out["co2_kg_h"] = round(fuel * 3600), round(fuel * 3600 * CO2_PER_KG)
    if alt_ft > 23000:
        out["contrail"] = bool(contrail_persists(air[0, 2], air[0, 3], pressure(alt_ft * 0.3048) / 100))
    try:
        found = hazards.warnings_at(feeds.in_force(), lat, lon, alt_ft)
        out["warnings"] = [{k: w[k] for k in ("hazard", "where", "detail", "top_ft")} for w in found]
    except feeds.FeedDown:
        pass
    return out


def _takeoff(path):
    """The airport where the recorded track begins, if it begins near the ground."""
    if not path or (path[0][3] or 0) > 1500:
        return None
    ports = list(planner.airports().values())
    km = geo.haversine(path[0][1], path[0][2], np.array([p["lat"] for p in ports]), np.array([p["lon"] for p in ports]))
    near = int(np.argmin(km))
    return {k: ports[near][k] for k in ("iata", "name", "city", "lat", "lon")} if km[near] < 15 else None


def _route(callsign, lat, lon, speed_kt, took_off):
    """Where the flight is going. Timetables reuse callsigns, so a route is dropped when the
    aircraft is nowhere near it or was seen taking off somewhere else."""
    known = feeds.callsign_route.get(callsign) if callsign.isalnum() else None
    if not known:
        return None

    def place(p):
        return {"iata": p["iata_code"], "name": p["name"], "city": p["municipality"], "lat": p["latitude"], "lon": p["longitude"]}

    a, b = place(known["origin"]), place(known["destination"])
    whole = float(geo.haversine(a["lat"], a["lon"], b["lat"], b["lon"]))
    flown, left = (float(geo.haversine(lat, lon, p["lat"], p["lon"])) for p in (a, b))
    elsewhere = took_off and geo.haversine(a["lat"], a["lon"], took_off["lat"], took_off["lon"]) > 50
    if elsewhere or flown + left > 1.3 * whole + 300:
        return None
    return {"origin": a, "destination": b, "airline": (known.get("airline") or {}).get("name"), "km": round(whole),
            "done": flown / max(flown + left, 1), "left_km": round(left),
            "left_min": round(left / (speed_kt * 1.852) * 60) if speed_kt > 100 else None}


def _burnt(plane, path):
    """Fuel used so far, by flying the recorded track through the fuel model."""
    if not plane or len(path) < 3:
        return None
    t, lat, lon = (np.array([p[i] for p in path], float) for i in (0, 1, 2))
    alt = np.array([p[3] or 0 for p in path], float)
    dt = np.maximum(np.diff(t), 1)
    # Winds along hours of past track aren't kept, so ground speed stands in for airspeed.
    speed = geo.haversine(lat[:-1], lon[:-1], lat[1:], lon[1:]) * 1000 / dt
    height = (alt[1:] + alt[:-1]) / 2
    mach = np.clip(speed / 300, 0.01, plane.mach)
    flow = plane.fuel_flow(typical_mass(plane), height, mach, climb_ms=np.clip(np.diff(alt) / dt, -15, 15))
    good = plane.can_fly(typical_mass(plane), height, mach)
    if not good.any():
        return None
    return round(float((flow * dt)[good].sum() / dt[good].sum() * dt[height > 0].sum()))


def along(path, km=60, feet=2000):
    """Addresses of the aircraft flying close to a planned path at this moment."""
    try:
        snap = snapshot()
    except feeds.FeedDown:
        return None
    p = np.array(path, float)
    course = geo.bearing(p[:-1, 0], p[:-1, 1], p[1:, 0], p[1:, 1])
    length = geo.haversine(p[:-1, 0], p[:-1, 1], p[1:, 0], p[1:, 1])
    # Stages are over 100 km long, so look every 20 km.
    spots = [(*geo.destination(p[i, 0], p[i, 1], course[i], d), p[i, 2]) for i in range(len(length)) for d in np.arange(0, length[i], 20)]
    lat, lon, alt = np.array(spots, float).T[..., None]
    near = (geo.haversine(lat, lon, snap.lat, snap.lon) < km) & (np.abs(snap.alt / 0.3048 - alt) < feet)
    return snap.hex[near.any(0)].tolist()


_featured = None


def featured():
    """One long flight whose take-off, destination and fuel are all known, for the story page."""
    global _featured
    snap = snapshot()
    if _featured is None or _featured[0] != snap.at:
        cruising = np.flatnonzero((snap.alt > 9500) & (snap.fuel > 1) & (snap.callsign != ""))
        best = None
        for i in cruising[np.argsort(-snap.fuel[cruising])][:8]:
            f = flight(str(snap.hex[i]))
            if not f or not f["route"] or not f["burnt_kg"]:
                continue
            # The most complete story is a flight around its middle.
            if best is None or abs(f["route"]["done"] - 0.6) < abs(best["route"]["done"] - 0.6):
                best = f
        _featured = (snap.at, best)
    return _featured[1]
