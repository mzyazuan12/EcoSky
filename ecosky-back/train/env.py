"""The Gymnasium environment the route agent learns in.

One episode is one flight: a random pair of airports, a random aircraft that can
make the trip and a random archived day of real weather. Each move is rewarded by
what it does to the cheapest cost still possible, so a perfect flight scores 0 and
flying the great circle scores about -1, on calm trips and stormy ones alike.
"""
import csv
import sys
from pathlib import Path

import gymnasium
import numpy as np

sys.path.insert(0, str(Path(__file__).parent.parent))
from ecosky import geo
from ecosky.agent import ACTIONS, SIZE, View
from ecosky.performance import DATA, fleet
from ecosky.route import SIDE, STAGES, CannotFly, Route
from train.archive import load


def large_airports():
    with open(DATA / "airports.csv", encoding="utf-8") as f:
        return np.array([(float(r["lat"]), float(r["lon"])) for r in csv.DictReader(f) if r["large"] == "1"])


class Trips:
    """Random flights through the archived weather of one split."""

    def __init__(self, split, rng, extra_storms):
        self.days, self.rng, self.extra_storms = load(split), rng, extra_storms
        self.airports, self.planes = large_airports(), list(fleet().values())

    def next(self):
        rng = self.rng
        while True:
            a = self.airports[rng.integers(len(self.airports))]
            km = geo.haversine(*a, self.airports[:, 0], self.airports[:, 1])
            b = self.airports[np.abs(km - rng.uniform(900, 14000)).argmin()]
            weather = self.days[rng.integers(len(self.days))]
            depart = weather.times[0] + rng.uniform(0, 6 * 3600)
            try:
                return Route(self.planes[rng.integers(len(self.planes))], tuple(a), tuple(b), weather, depart,
                             self._storms(a, b) if self.extra_storms else None)
            except CannotFly:
                continue

    def _storms(self, a, b):
        """Up to three made-up storm areas on the way, so the agent also meets the big ones that warnings draw."""
        rng, km = self.rng, geo.haversine(*a, *b)
        discs = []
        for _ in range(rng.integers(0, 4)):
            lat, lon = geo.destination(*a, geo.bearing(*a, *b), km * rng.uniform(0.15, 0.85))
            lat, lon = geo.destination(lat, lon, rng.uniform(0, 360), km * rng.uniform(0, 0.08))
            discs.append((lat, lon, rng.uniform(80, 500), rng.uniform(9000, 14000)))

        def inside(lat, lon, clock, levels):
            hit = np.zeros((*lat.shape, len(levels)), bool)
            for y, x, radius, top in discs:
                hit |= (geo.haversine(lat, lon, y, x) < radius)[..., None] & (levels < top)
            return hit
        return inside


class RouteEnv(gymnasium.Env):
    def __init__(self, config=None):
        self.observation_space = gymnasium.spaces.Box(-np.inf, np.inf, (SIZE,), np.float32)
        self.action_space = gymnasium.spaces.Discrete(len(ACTIONS))
        self.trips = None

    def reset(self, *, seed=None, options=None):
        super().reset(seed=seed)
        if self.trips is None or seed is not None:
            self.trips = Trips("train", self.np_random, extra_storms=True)
        self.route = self.trips.next()
        self.view = View(self.route)
        self.left = self.route.solve()[1]
        direct, best = self.route.direct.cost.sum(), self.left[0, SIDE, self.route.start]
        self.scale = max(direct - best, 0.003 * direct)  # a trip with nothing to gain would divide by zero
        self.i, self.j, self.level, self.mass = 0, SIDE, self.route.start, self.route.mass
        return self.view.at(0, self.j, self.level, self.mass), {}

    def step(self, action):
        i, before, could = self.i, self.level, self.left[self.i, self.j, self.level]
        self.j, self.level, burn, storm = self.route.step(i, self.j, before, self.mass, *ACTIONS[action])
        self.mass -= burn
        cost = burn + storm
        self.i += 1
        done = self.i == STAGES
        if done:
            seen = np.zeros(SIZE, np.float32)
        else:
            seen = self.view.at(self.i, self.j, self.level, self.mass)
        return seen, float((could - cost - self.left[self.i, self.j, self.level]) / self.scale), done, False, {}
