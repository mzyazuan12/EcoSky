"""Wind, temperature, humidity and storms at cruising height.

Everything comes from GFS, the global forecast NOAA runs four times a day and
publishes for free. Only the few fields a jet cares about are downloaded.
"""
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import eccodes
import numpy as np
import requests

from .performance import altitude

BUCKET = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
LEVELS_MB = np.array([350, 300, 250, 200, 150])  # FL266 to FL445
VARIABLES = ("UGRD", "VGRD", "TMP", "RH")
STORM_RAIN = 1.5 / 3600  # kg/m2/s of convective rain, 1.5 mm an hour
CYCLE = 6 * 3600


class WeatherUnavailable(Exception):
    pass


class Weather:
    """A few forecast hours stacked in time.

    air:   [time, level, lat, lon, (u m/s, v m/s, temperature K, relative humidity %)]
    storm: [time, lat, lon] height in metres of the storm tops, 0 where there is no storm
    Latitude runs 90 to -90 and longitude 0 to 359, one degree apart.
    """

    def __init__(self, times, air, storm, run=None):
        self.times, self.air, self.storm, self.run = np.asarray(times, float), air, storm, run

    def _when(self, t):
        """The two forecast hours around `t` and how far between them it is."""
        x = np.interp(t, self.times, np.arange(len(self.times)))
        i = np.minimum(x.astype(int), max(len(self.times) - 2, 0))
        return i, x - i

    def column(self, lat, lon, t):
        """Air above each place at time `t`: an array ending in [level, (u, v, temperature, humidity)]."""
        lat, lon, t = np.broadcast_arrays(*(np.asarray(a, float) for a in (lat, lon, t)))
        y, x = np.clip(90 - lat, 0, 180), lon % 360
        y0, x0 = np.minimum(y.astype(int), 179), x.astype(int)
        t0, ft = self._when(t)
        fy, fx = y - y0, x - x0
        out = 0.0
        for dt, wt in ((0, 1 - ft), (1, ft)):
            for dy, wy in ((0, 1 - fy), (1, fy)):
                for dx, wx in ((0, 1 - fx), (1, fx)):
                    corner = self.air[np.minimum(t0 + dt, len(self.times) - 1), :, y0 + dy, (x0 + dx) % 360]
                    out = out + (wt * wy * wx).astype(np.float32)[..., None, None] * corner
        return out

    def sample(self, lat, lon, press_mb, t):
        """Air at one pressure per place: an array ending in (u, v, temperature, humidity)."""
        return np.einsum("...l,...lv->...v", level_weights(press_mb), self.column(lat, lon, t))

    def storm_top(self, lat, lon, t):
        """Height in metres of the storm at a place, 0 where the sky is clear."""
        lat, lon, t = np.broadcast_arrays(*(np.asarray(a, float) for a in (lat, lon, t)))
        i, f = self._when(t)
        i = np.minimum(i + (f > 0.5), len(self.times) - 1)
        return self.storm[i, np.rint(np.clip(90 - lat, 0, 180)).astype(int), np.rint(lon).astype(int) % 360]


# Percent. GFS stops at 100, so air between a saturated point and a dry one reads lower;
# at 93 the interpolated sky has as much contrail air as the forecast's own points.
SATURATED = 93


def level_weights(press_mb):
    """How much of each forecast level to mix for the air at `press_mb`."""
    z = np.interp(-np.log(press_mb), -np.log(LEVELS_MB), np.arange(len(LEVELS_MB)))
    return np.maximum(1 - np.abs(z[..., None] - np.arange(len(LEVELS_MB))), 0)


def contrail_persists(temp_k, humidity, press_mb, efficiency=0.35):
    """Whether an engine's trail forms here and then spreads instead of fading.

    It forms below the Schmidt-Appleman temperature and lasts in air saturated over
    ice, which is what GFS humidity measures at this height.
    """
    slope = 1.23 * 1004 * press_mb * 100 / (0.622 * 43.2e6 * (1 - efficiency))
    x = np.log(np.maximum(slope - 0.053, 1e-6))
    threshold = 273.15 - 46.46 + 9.43 * x + 0.72 * x**2
    return (temp_k < threshold) & (humidity >= SATURATED)


def fetch(run, hours, session=None):
    """Download forecast `hours` of the GFS run that started at epoch second `run`."""
    session = session or requests.Session()
    with ThreadPoolExecutor(len(hours)) as pool:
        slices = list(pool.map(lambda h: _fetch_hour(session, run, h), hours))
    return Weather([run + h * 3600 for h in hours], np.stack([a for a, _ in slices]), np.stack([s for _, s in slices]), run)


def latest_run(now=None, session=None):
    """The newest run whose whole forecast is up. Runs appear about four to five hours after they start."""
    session = session or requests.Session()
    now = now or time.time()
    first = int(now // CYCLE * CYCLE)
    for run in range(first, first - 5 * CYCLE, -CYCLE):
        if session.head(_url(run, 30) + ".idx", timeout=20).status_code == 200:
            return run
    raise WeatherUnavailable("NOAA has not published a forecast in the last day")


def _url(run, hour):
    d = datetime.fromtimestamp(run, timezone.utc)
    return f"{BUCKET}/gfs.{d:%Y%m%d}/{d:%H}/atmos/gfs.t{d:%H}z.pgrb2.1p00.f{hour:03d}"


def _fetch_hour(session, run, hour):
    url = _url(run, hour)
    index = session.get(url + ".idx", timeout=30)
    if index.status_code != 200:
        raise WeatherUnavailable(f"no forecast at {url}")
    rows = [line.split(":") for line in index.text.splitlines()]
    want = {(v, f"{mb} mb"): (z, k) for z, mb in enumerate(LEVELS_MB) for k, v in enumerate(VARIABLES)}
    want[("CPRAT", "surface")], want[("PRES", "convective cloud top level")] = "rain", "top"
    air = np.zeros((len(LEVELS_MB), 181, 360, len(VARIABLES)), np.float16)
    extra, found = {}, set()
    for i, row in enumerate(rows):
        key = (row[3], row[4])
        if key not in want or key in found or "ave" in row[5]:
            continue
        found.add(key)
        end = int(rows[i + 1][1]) - 1 if i + 1 < len(rows) else ""
        part = session.get(url, headers={"Range": f"bytes={row[1]}-{end}"}, timeout=60)
        part.raise_for_status()
        grid = _decode(part.content)
        if isinstance(want[key], str):
            extra[want[key]] = grid
        else:
            z, k = want[key]
            air[z, :, :, k] = grid
    if len(found) != len(want):
        raise WeatherUnavailable(f"{len(want) - len(found)} fields missing at {url}")
    stormy = (extra["rain"] >= STORM_RAIN) & (extra["top"] > 0)
    return air, np.where(stormy, altitude(np.where(stormy, extra["top"], 1e5)), 0).astype(np.float32)


def _decode(message):
    handle = eccodes.codes_new_from_message(message)
    try:
        eccodes.codes_set(handle, "missingValue", -1)
        return eccodes.codes_get_values(handle).reshape(181, 360)
    finally:
        eccodes.codes_release(handle)
