"""Flying one airliner from A to B through real weather.

The cruise is cut into stages. At the start of each stage the aircraft may
drift left or right of the great circle and step up or down 2,000 ft, then flies
the stage through the forecast wind. `fly` scores any such plan in kilograms of
fuel. The great circle, the learned agent and the exact optimum are all scored
by it, so their numbers can be compared.
"""
from dataclasses import dataclass

import numpy as np

from . import geo
from .performance import CO2_PER_KG, G, FUEL_HEAT, pressure, sound_speed, temperature
from .weather import contrail_persists, level_weights

STAGES = 40
SIDE = 20  # lateral steps either side of the great circle, each a quarter of a stage long
WIDTH = 2 * SIDE + 1
TURNS = np.arange(-2, 3)  # lateral steps an aircraft can take in one stage
CLIMBS = np.arange(-1, 2)  # flight levels it can change by in one stage
FLIGHT_LEVELS = np.arange(290, 411, 20)
LEVELS_M = FLIGHT_LEVELS * 30.48
STORM_COST = 0.5  # a stretch inside a storm counts as burning this much extra fuel
CLIMB_EFFICIENCY = 0.33  # share of fuel energy that ends up as height
MIN_CRUISE_KM = 100
_WEIGHTS = level_weights(pressure(LEVELS_M) / 100)
_TURN_TO = np.arange(WIDTH)[:, None] + TURNS  # [lateral, turn] -> lateral at the next stage


class CannotFly(Exception):
    """The aircraft can't make this trip. The message says why, in words for the user."""


@dataclass
class Flown:
    lateral: list
    level: list
    fuel_kg: float
    minutes: float
    km: float
    storm_km: float
    contrail_km: float
    cost: np.ndarray  # fuel plus storm cost of each stage
    mass: np.ndarray  # kg at the start of each stage


class Route:
    def __init__(self, plane, origin, destination, weather, depart, hazards=None, altitude_m=None):
        """`altitude_m` is set for an aircraft already in the air, so there is no climb to fly."""
        self.plane, self.origin, self.destination, self.depart = plane, origin, destination, depart
        self.km = float(geo.haversine(*origin, *destination))
        self._weigh(altitude_m)
        self._lay_out(weather, depart, hazards)
        self.direct = self.fly(self._direct_plan())

    # --- the aircraft -------------------------------------------------------

    def _weigh(self, altitude_m):
        """Load the aircraft for the trip, then climb it to its first cruising level."""
        plane = self.plane
        landing = plane.oew + plane.payload
        mid_m = 11000.0
        speed = plane.mach * sound_speed(temperature(mid_m))
        fuel = 0.0
        for _ in range(12):  # heavier with more fuel, so repeat until it settles
            burn = float(plane.fuel_flow(landing + fuel / 2, mid_m)) / speed * 1000 * self.km * 1.04
            spare = 0.05 * burn + 1800 * float(plane.fuel_flow(landing, mid_m))
            fuel = burn + spare
            landing = min(landing, plane.mtow - fuel)
            if landing < plane.oew + plane.least_payload:
                raise CannotFly(f"{self.km:,.0f} km is too far for the {plane.name}")
        mass = landing + fuel
        self.payload_kg = landing - plane.oew
        self.takeoff_kg = mass if altitude_m is None else None
        if altitude_m is None:
            self.start = self._best_level(mass * 0.98)
            self.climb = self._climb(mass, LEVELS_M[self.start])
        else:
            self.start = int(np.abs(LEVELS_M - altitude_m).argmin())
            self.climb = (0.0, 0.0, 0.0)
        self.descent = self._descend(landing + spare, LEVELS_M[self.start])
        self.cruise_km = self.km - self.climb[1] - self.descent[1]
        if self.cruise_km < MIN_CRUISE_KM:
            raise CannotFly("This trip is nearly all climb and descent, so there is no cruise left to improve")
        self.mass = mass - self.climb[0]
        if not plane.can_hold(self.mass, LEVELS_M[self.start]):
            self.start = self._best_level(self.mass)

    def _best_level(self, mass):
        """The level that burns least per kilometre in still air at this weight."""
        flow = self.plane.fuel_flow(mass, LEVELS_M) / sound_speed(temperature(LEVELS_M))
        return int(np.where(self.plane.can_hold(mass, LEVELS_M), flow, np.inf).argmin())

    def _climb(self, mass, top_m):
        """Fuel kg, km and seconds from the runway to `top_m`."""
        h = np.arange(150, top_m, 300.0)
        rate = np.interp(h, [0, 3000, 8000, 12500], [12.0, 11.0, 8.0, 3.5])
        mach = _low_level_mach(h, self.plane.mach)
        seconds = 300 / rate
        fuel = self.plane.fuel_flow(mass, h, mach, climb_ms=rate) * seconds
        return float(fuel.sum()), float((mach * sound_speed(temperature(h)) * seconds).sum() / 1000), float(seconds.sum())

    def _descend(self, mass, top_m):
        h = np.arange(150, top_m, 300.0)
        mach = _low_level_mach(h, self.plane.mach)
        speed = mach * sound_speed(temperature(h))
        rate = speed * np.tan(np.radians(3))
        seconds = 300 / rate
        fuel = self.plane.fuel_flow(mass, h, mach, climb_ms=-rate) * seconds
        return float(fuel.sum()), float((speed * seconds).sum() / 1000), float(seconds.sum())

    # --- the sky ------------------------------------------------------------

    def _lay_out(self, weather, depart, hazards):
        """Work out the time and hazard of every stage the aircraft could fly."""
        course = geo.bearing(*self.origin, *self.destination)
        along = self.climb[1] + np.linspace(0, self.cruise_km, 2 * STAGES + 1)  # every half stage
        lat, lon = geo.destination(*self.origin, course, along)
        ahead = geo.bearing(lat, lon, *self.destination)
        step = self.cruise_km / STAGES / 4
        half = np.arange(-2 * SIDE, 2 * SIDE + 1) / 2 * step
        flat, flon = geo.destination(lat[:, None], lon[:, None], ahead[:, None] + 90, half)
        tas = self.plane.mach * sound_speed(temperature(11000.0))
        clock = depart + self.climb[2] + (along - self.climb[1]) * 1000 / tas
        self.lat, self.lon, self.clock = flat[::2, ::2], flon[::2, ::2], clock[::2]

        air = np.einsum("zl,ijlv->ijzv", _WEIGHTS, weather.column(self.lat, self.lon, self.clock[:, None]))
        u, v, self.temp = air[..., 0], air[..., 1], air[..., 2]
        self.contrail = contrail_persists(self.temp, air[..., 3], pressure(LEVELS_M) / 100)

        tops = weather.storm_top(flat, flon, clock[:, None])
        storm = tops[..., None] > LEVELS_M
        if hazards is not None:
            storm |= hazards(flat, flon, clock[:, None], LEVELS_M)

        # Every stage: from lateral j, turning by TURNS, at each level.
        to = np.clip(_TURN_TO, 0, WIDTH - 1)
        a_lat, a_lon = self.lat[:-1, :, None], self.lon[:-1, :, None]
        b_lat, b_lon = self.lat[1:][:, to], self.lon[1:][:, to]
        self.dist = geo.haversine(a_lat, a_lon, b_lat, b_lon)
        out = np.radians(geo.bearing(a_lat, a_lon, b_lat, b_lon))[..., None]
        into = np.radians(geo.bearing(b_lat, b_lon, a_lat, a_lon) + 180)[..., None]
        tail, cross = 0.0, 0.0
        for c, uu, vv in ((out, u[:-1, :, None], v[:-1, :, None]), (into, u[1:][:, to], v[1:][:, to])):
            tail = tail + (uu * np.sin(c) + vv * np.cos(c)) / 2
            cross = cross + (uu * np.cos(c) - vv * np.sin(c)) / 2
        warm = (self.temp[:-1, :, None] + self.temp[1:][:, to]) / 2
        tas = self.plane.mach * sound_speed(warm)
        self.seconds = self.dist[..., None] * 1000 / (np.sqrt(tas**2 - cross**2) + tail)
        # Fuel flow at a fixed Mach number grows with the speed of sound.
        self.warmth = np.sqrt(warm / temperature(LEVELS_M))
        i, j = np.arange(STAGES)[:, None, None], np.arange(WIDTH)[None, :, None]
        self.storm = (storm[2 * i, 2 * j] / 4 + storm[2 * i + 1, np.clip(j + _TURN_TO, 0, 4 * SIDE)] / 2
                      + storm[2 * i + 2, 2 * to] / 4)

        self._masses = np.linspace(self.plane.oew, self.plane.mtow, 24)
        self._flow = np.stack([self.plane.fuel_flow(self._masses, h) for h in LEVELS_M])

    def flow(self, mass):
        """Fuel flow in kg/s at every level, in standard air."""
        x = (mass - self._masses[0]) / (self._masses[1] - self._masses[0])
        k = int(np.clip(x, 0, len(self._masses) - 2))
        return self._flow[:, k] + (x - k) * (self._flow[:, k + 1] - self._flow[:, k])

    # --- flying a plan ------------------------------------------------------

    def step(self, i, j, level, mass, turn, climb):
        """Fly stage `i`. Returns the new lateral, level, fuel burnt and storm cost."""
        j2 = int(np.clip(j + turn, *reach(i + 1)))
        turn = j2 - j + 2
        level2 = int(np.clip(level + climb, 0, len(LEVELS_M) - 1))
        if level2 > level and not self.plane.can_hold(mass, LEVELS_M[level2]):
            level2 = level
        burn = self.flow(mass)[level2] * self.warmth[i, j, turn, level2] * self.seconds[i, j, turn, level2]
        storm = burn * STORM_COST * self.storm[i, j, turn, level2]
        burn += height_fuel(mass, LEVELS_M[level2] - LEVELS_M[level])
        return j2, level2, float(burn), float(storm)

    def fly(self, choose):
        """Fly the whole trip. `choose(i, j, level, mass)` returns (turn, climb) for each stage."""
        j, level, mass = SIDE, self.start, self.mass
        lateral, levels, cost, masses = [j], [level], [], []
        fuel, seconds = self.climb[0] + self.descent[0], self.climb[2] + self.descent[2]
        km, storm_km, contrail_km = self.climb[1] + self.descent[1], 0.0, 0.0
        for i in range(STAGES):
            j2, level2, burn, storm = self.step(i, j, level, mass, *choose(i, j, level, mass))
            turn = j2 - j + 2
            d = float(self.dist[i, j, turn])
            seconds += float(self.seconds[i, j, turn, level2])
            storm_km += d * float(self.storm[i, j, turn, level2])
            contrail_km += d * (self.contrail[i, j, level2] / 2 + self.contrail[i + 1, j2, level2] / 2)
            masses.append(mass)
            km, fuel, mass = km + d, fuel + burn, mass - burn
            cost.append(burn + storm)
            j, level = j2, level2
            lateral.append(j)
            levels.append(level)
        # Height left at the end is worth fuel on the way down.
        credit = height_fuel(mass, LEVELS_M[self.start] - LEVELS_M[level])
        cost[-1] += credit
        return Flown(lateral, levels, fuel + credit, seconds / 60, km, storm_km, float(contrail_km), np.array(cost), np.array(masses))

    def _direct_plan(self):
        """The great circle, stepping up as the aircraft gets lighter. No knowledge of wind."""
        return lambda i, j, level, mass: (0, int(np.clip(self._best_level(mass) - level, -1, 1)))

    def optimum(self):
        """The cheapest plan there is on this grid."""
        best = self.solve()[0]
        return self.fly(lambda i, j, level, mass: best[i, j, level])

    def solve(self):
        """Work backwards from the end: the best move from every place, and what the rest of the trip then costs."""
        masses = self.direct.mass  # the best route burns nearly the same, so its weight is close enough
        nl = len(LEVELS_M)
        value = np.full((WIDTH, nl), np.inf)
        value[SIDE] = [height_fuel(masses[-1], LEVELS_M[self.start] - h) for h in LEVELS_M]
        best, left = np.zeros((STAGES, WIDTH, nl, 2), int), np.zeros((STAGES + 1, WIDTH, nl))
        left[STAGES] = value
        inside = (_TURN_TO >= 0) & (_TURN_TO < WIDTH)
        to = np.clip(_TURN_TO, 0, WIDTH - 1)
        for i in reversed(range(STAGES)):
            burn = self.flow(masses[i]) * self.warmth[i] * self.seconds[i] * (1 + STORM_COST * self.storm[i])
            arrive = burn + np.where(inside[..., None], value[to], np.inf)  # [lateral, turn, new level]
            holds = self.plane.can_hold(masses[i], LEVELS_M)
            options = np.full((WIDTH, nl, len(TURNS), len(CLIMBS)), np.inf)
            for c, climb in enumerate(CLIMBS):
                for level in range(nl):
                    new = level + climb
                    if 0 <= new < nl and (holds[new] or climb <= 0):
                        options[:, level, :, c] = arrive[:, :, new] + height_fuel(masses[i], LEVELS_M[new] - LEVELS_M[level])
            flat = options.reshape(WIDTH, nl, -1)
            pick = flat.argmin(-1)
            value = np.take_along_axis(flat, pick[..., None], -1)[..., 0]
            best[i, ..., 0], best[i, ..., 1] = TURNS[pick // len(CLIMBS)], CLIMBS[pick % len(CLIMBS)]
            left[i] = value
        return best, left

    def path(self, flown):
        """The flown line as [lat, lon, altitude m], runway to runway."""
        i = np.arange(STAGES + 1)
        cruise = np.stack([self.lat[i, flown.lateral], self.lon[i, flown.lateral], LEVELS_M[flown.level]], 1)
        ends = [[*self.origin, 0.0]] if self.takeoff_kg else []
        return np.concatenate([np.array(ends).reshape(-1, 3), cruise, [[*self.destination, 0.0]]])


def reach(i):
    """The laterals from which the destination can still be reached after stage `i`."""
    room = min(SIDE, 2 * (STAGES - i))
    return SIDE - room, SIDE + room


def height_fuel(mass, metres):
    """Fuel to gain height. Half of it comes back when the aircraft loses that height again."""
    fuel = mass * G * metres / CLIMB_EFFICIENCY / FUEL_HEAT
    return fuel if metres > 0 else fuel / 2


def co2(fuel_kg):
    return fuel_kg * CO2_PER_KG


def _low_level_mach(alt_m, cruise):
    """250 kt below 10,000 ft and 290 kt above it, until that reaches cruising Mach."""
    knots = np.where(alt_m < 3048, 250, 290)
    q = (1 + 0.2 * (knots * 0.514444 / 340.29) ** 2) ** 3.5 - 1
    mach = np.sqrt(5 * ((q * 101325 / pressure(alt_m) + 1) ** (2 / 7) - 1))
    return np.minimum(mach, cruise)
