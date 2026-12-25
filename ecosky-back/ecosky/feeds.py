"""Live sources, fetched politely.

A Feed keeps the last good answer and refreshes it in the background, so a slow or
broken source never blocks a page: people see slightly older data and its age.
"""
import csv
import gzip
import io
import json
import logging
import os
import threading
import time
from pathlib import Path

import numpy as np
import requests

from . import weather

CACHE = Path(os.environ.get("ECOSKY_CACHE") or Path(__file__).parent.parent / ".cache")
# Some hosts can't reach OpenSky. They read a copy of its positions kept elsewhere and go without tracks.
COPY = os.environ.get("ECOSKY_STATES")
# Where to ask for a newer copy, and the GitHub token that allows it.
RENEW, COPY_TOKEN = os.environ.get("ECOSKY_RENEW"), os.environ.get("ECOSKY_TOKEN")
OPENSKY = COPY or "https://opensky-network.org/api/states/all"
OPENSKY_TOKEN = "https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token"
AIRCRAFT_DB = "https://raw.githubusercontent.com/wiedehopf/tar1090-db/csv/aircraft.csv.gz"
SIGMETS = ("https://aviationweather.gov/api/data/isigmet?format=json", "https://aviationweather.gov/api/data/airsigmet?format=json")
# Vercel pauses a server between requests, so there an answer is held back this many seconds for a download to finish.
HOLD = 20 if os.environ.get("VERCEL") else 0
log = logging.getLogger(__name__)
http = requests.Session()
http.headers["User-Agent"] = "EcoSky"


class FeedDown(Exception):
    pass


class Feed:
    def __init__(self, load, every):
        self.load, self.every = load, every
        self.value, self.at, self.error, self._tried = None, 0.0, None, 0.0
        self._lock = threading.Lock()

    def get(self, wait=True):
        """The latest value. When there has never been one, wait for it, or give up and let it load behind you."""
        if self.value is None and wait:
            with self._lock:
                if self.value is None:
                    if time.time() - self._tried < 15:
                        raise FeedDown(self.error)
                    self._refresh()
            if self.value is None:
                raise FeedDown(self.error)
        elif time.time() - max(self.at, self._tried - self.every + 60) > self.every and self._lock.acquire(blocking=False):
            load = threading.Thread(target=self._refresh_and_release, daemon=True)
            load.start()
            load.join(HOLD)
        if self.value is None:
            raise FeedDown(self.error)
        return self.value

    def _refresh_and_release(self):
        try:
            self._refresh()
        finally:
            self._lock.release()

    def _refresh(self):
        self._tried = time.time()
        try:
            self.value, self.at = self.load()
            self.error = None
        except Exception as e:  # any source can fail in any way, and none may take the server down
            self.error = f"{type(e).__name__}: {e}"[:300]

    def status(self):
        return {"age_s": round(time.time() - self.at) if self.at else None, "every_s": self.every, "error": self.error}


class Lookup:
    """Answers to one-off questions, remembered for a while. An old answer beats none, except about where aircraft are."""

    def __init__(self, ask, keep_s, size=2000, old_will_do=True):
        self.ask, self.keep_s, self.size, self.old_will_do, self._known = ask, keep_s, size, old_will_do, {}

    def get(self, *key):
        hit = self._known.get(key)
        if hit and time.time() - hit[1] < self.keep_s:
            return hit[0]
        try:
            answer = self.ask(*key)
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return hit[0] if hit and self.old_will_do else None
        while len(self._known) >= self.size:
            self._known.pop(next(iter(self._known)), None)
        self._known[key] = (answer, time.time())
        return answer


def get_json(url, **kw):
    r = http.get(url, timeout=kw.pop("timeout", 15), **kw)
    r.raise_for_status()
    return r.json()


# --- every aircraft in the air ---------------------------------------------

def _opensky_account():
    account = os.environ.get("OPENSKY_CLIENT_ID"), os.environ.get("OPENSKY_CLIENT_SECRET")
    return account if all(account) else None


def opensky_interval():
    """OpenSky allows about 100 worldwide snapshots a day without an account and 1,000 with one."""
    return 90 if _opensky_account() else 900


def _opensky_headers():
    if COPY:
        return {"Authorization": f"Bearer {COPY_TOKEN}", "Accept": "application/vnd.github.raw+json"} if COPY_TOKEN else {}
    account = _opensky_account()
    if not account:
        return {}
    who, secret = account
    r = http.post(OPENSKY_TOKEN, timeout=20, data={"grant_type": "client_credentials", "client_id": who, "client_secret": secret})
    r.raise_for_status()
    return {"Authorization": "Bearer " + r.json()["access_token"]}


_renewed = 0.0


def _renew_copy():
    """Start the job that saves a newer copy. It takes about a minute, so don't ask again right away."""
    global _renewed
    if not RENEW or not COPY_TOKEN or time.time() - _renewed < 180:
        return
    _renewed = time.time()
    try:
        http.post(RENEW, headers=_opensky_headers(), json={"ref": "main"}, timeout=10).raise_for_status()
    except requests.RequestException as e:
        log.warning("could not ask for new positions: %s", e)


def load_states():
    """The latest OpenSky snapshot. A copy on disk means a restart doesn't spend the day's allowance."""
    saved = CACHE / "states.json"
    data = json.loads(saved.read_text()) if saved.exists() else None
    if not data or time.time() - data["time"] >= opensky_interval():
        data = get_json(OPENSKY, headers=_opensky_headers(), timeout=40)
        if not data.get("states"):
            raise ValueError("OpenSky sent an empty snapshot")
        if time.time() - data["time"] >= opensky_interval():
            _renew_copy()
        if time.time() - data["time"] > 3 * 3600:
            raise ValueError("The newest positions are hours old")
        _save(saved, json.dumps(data).encode())
    return data, float(data["time"])


def load_types():
    """Every known aircraft's type and registration, by its transponder address."""
    saved = CACHE / "aircraft.npz"
    if not saved.exists() or time.time() - saved.stat().st_mtime > 30 * 86400:
        try:
            r = http.get(AIRCRAFT_DB, timeout=120)
            r.raise_for_status()
            rows = csv.reader(io.TextIOWrapper(gzip.GzipFile(fileobj=io.BytesIO(r.content)), "utf-8", "replace"), delimiter=";")
            rows = sorted((int(x[0], 16), x[2][:4], x[1][:10]) for x in rows if len(x) > 2 and x[2] and len(x[0]) == 6)
            out = io.BytesIO()
            np.savez_compressed(out, hex=np.array([x[0] for x in rows], np.uint32),
                                type=np.array([x[1] for x in rows], "U4"), reg=np.array([x[2] for x in rows], "U10"))
            _save(saved, out.getvalue())
        except requests.RequestException:
            if not saved.exists():
                raise
    with np.load(saved) as f:
        return {k: f[k] for k in f.files}, saved.stat().st_mtime


# --- the sky ----------------------------------------------------------------

def load_weather():
    """GFS from now until 18 hours ahead."""
    run = weather.latest_run(session=http)
    first = max(3, int((time.time() - run) // 10800) * 3)
    return weather.fetch(run, [first + h for h in (0, 6, 12, 18)], session=http), time.time()


def load_warnings():
    """Every storm, turbulence, icing and ash warning (SIGMET) in force in the world."""
    world, us = (get_json(u) for u in SIGMETS)
    out = []
    for x in world:
        out.append((x["hazard"], x.get("firName") or x.get("firId") or "", x.get("qualifier") or "",
                    x.get("base"), x.get("top"), x["validTimeTo"], x.get("coords")))
    for x in us:
        out.append((x["hazard"], "United States", "", x.get("altitudeLow1"), x.get("altitudeHi2") or x.get("altitudeHi1"),
                    x["validTimeTo"], x.get("coords")))
    return [
        {"hazard": h, "where": where, "detail": detail, "base_ft": base or 0, "top_ft": top or 60000, "until": until,
         "area": [[c["lat"], c["lon"]] for c in area]}
        for h, where, detail, base, top, until, area in out
        if area and len(area) > 2 and all(isinstance(c, dict) and c.get("lat") is not None and c.get("lon") is not None for c in area)
    ], time.time()


def _save(path, data):
    CACHE.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix(f".{os.getpid()}.part")
    part.write_bytes(data)
    part.replace(path)


states = Feed(load_states, opensky_interval())
types = Feed(load_types, 86400)
sky = Feed(load_weather, 3600)
warnings = Feed(load_warnings, 600)
FEEDS = {"aircraft": states, "aircraft_types": types, "wind": sky, "warnings": warnings}


def in_force():
    """The warnings that haven't ended, however old the last list is."""
    return [w for w in warnings.get() if w["until"] > time.time()]


# --- one aircraft or one place ----------------------------------------------

def _opensky_track(hex_id):
    if COPY:
        return None
    return get_json("https://opensky-network.org/api/tracks/all", params={"icao24": hex_id, "time": 0})["path"]


def _callsign_route(callsign):
    r = http.get(f"https://api.adsbdb.com/v0/callsign/{callsign}", timeout=10)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    return r.json()["response"]["flightroute"]


def _aircraft_info(hex_id):
    r = http.get(f"https://api.adsbdb.com/v0/aircraft/{hex_id}", timeout=10)
    if r.status_code == 404:
        return None
    r.raise_for_status()
    return r.json()["response"]["aircraft"]


def _heard(url, timeout):
    """Aircraft as adsb.lol hears them. It says how long ago that was, which has to become a time before the answer ages here."""
    found = get_json(url, timeout=timeout)["ac"]
    return [{**a, "at": time.time() - a.get("seen_pos", 0)} for a in found]


def _transponder(hex_id):
    found = _heard(f"https://api.adsb.lol/v2/hex/{hex_id}", 10)
    return found[0] if found else None


def _area(lat, lon, nm):
    return _heard(f"https://api.adsb.lol/v2/lat/{lat}/lon/{lon}/dist/{nm}", 15)


def _forecast(places):
    data = get_json("https://api.open-meteo.com/v1/forecast", params={
        "latitude": ",".join(str(p[0]) for p in places), "longitude": ",".join(str(p[1]) for p in places),
        "hourly": "cape,weather_code", "current": "temperature_2m,wind_speed_10m,weather_code",
        "forecast_hours": 24, "timeformat": "unixtime", "wind_speed_unit": "kn"})
    return data if isinstance(data, list) else [data]


track = Lookup(_opensky_track, 120, 300)
callsign_route = Lookup(_callsign_route, 6 * 3600)
aircraft_info = Lookup(_aircraft_info, 86400)
transponder = Lookup(_transponder, 5, old_will_do=False)
area = Lookup(_area, 10, 200, old_will_do=False)
forecast = Lookup(_forecast, 900, 300)
