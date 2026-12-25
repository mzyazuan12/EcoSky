"""How much fuel an airliner burns.

The Poll-Schumann model: drag from the aircraft's shape, weight and speed,
divided by how efficiently its engines turn fuel into thrust.
Equations: Poll & Schumann, The Aeronautical Journal, 2021 (parts 1-3) and 2024.
The parameter tables in data/ come from pycontrails (Apache-2.0).
"""
import csv
from functools import lru_cache
from pathlib import Path

import numpy as np

DATA = Path(__file__).parent / "data"
G, KAPPA, R_AIR = 9.80665, 1.4, 287.05
FUEL_HEAT = 43.13e6  # J per kg of Jet A-1
CO2_PER_KG = 3.16  # kg of CO2 per kg of jet fuel, the ICAO figure
WEAR = 0.025  # efficiency an average in-service engine has lost


def pressure(alt_m):
    """Standard-atmosphere pressure in Pa."""
    alt_m = np.asarray(alt_m, float)
    low = 101325 * (1 - 2.25577e-5 * np.minimum(alt_m, 11000)) ** 5.25588
    return low * np.exp(-np.maximum(alt_m - 11000, 0) / 6341.62)


def altitude(press_pa):
    """Standard-atmosphere altitude in m, the reverse of pressure()."""
    press_pa = np.asarray(press_pa, float)
    low = (1 - (np.maximum(press_pa, 22632) / 101325) ** (1 / 5.25588)) / 2.25577e-5
    return low - 6341.62 * np.log(np.minimum(press_pa, 22632) / 22632)


def temperature(alt_m):
    """Standard-atmosphere temperature in K."""
    return 288.15 - 0.0065 * np.minimum(np.asarray(alt_m, float), 11000)


def sound_speed(temp_k):
    return np.sqrt(KAPPA * R_AIR * temp_k)


class Aircraft:
    def __init__(self, row):
        n = {k: float(v) for k, v in row.items() if v and k not in ("ICAO", "Manufacturer", "Type", "WV", "winglets")}
        self.code = row["ICAO"]
        self.name = f"{row['Manufacturer']} {row['Type']}"
        self.mtow, self.oew, self.mzfw = n["MTOM_kg"], n["OEM_i_kg"], n["MZFM_kg"]
        self.ceiling_ft = n["FL_max"] * 100
        # Crews cruise a little under the type's limit: 0.78 for an A320, 0.85 for a 787.
        self.mach = min(n["MMO"] - 0.04, 0.85)
        # Airlines fill about 70% of the weight they could lift. On their longest routes they
        # carry less to make room for fuel, down to roughly a full cabin without cargo.
        self.payload, self.least_payload = 0.7 * n["MPM_i_kg"], 0.35 * n["MPM_i_kg"]
        self._p, self._winglets = n, row["winglets"] == "yes"

    def _drag_and_lift(self, mass, alt_m, mach, temp_k):
        p = self._p
        press = pressure(alt_m)
        q = KAPPA / 2 * press * mach**2 * p["Sref_m2"]
        lift = mass * G / q
        viscosity = 1.458e-6 * temp_k**1.5 / (110.4 + temp_k)
        reynolds = p["Sref_m2"] ** 0.5 * mach * press / viscosity * np.sqrt(KAPPA / (R_AIR * temp_k))
        parasitic = 0.0269 / reynolds**0.14 * p["psi_0"]
        cos = p["cos_sweep"]
        oswald = (1.075 if self._winglets else 1.0) / (
            1.03 + p["delta_2"] + 0.8 * (1 - 0.53 * cos) * parasitic * np.pi * p["AR"]
        )
        x = mach * cos / (p["wing_constant"] - 0.1 * lift / cos**2)
        wave = cos**3 * p["j_1"] * np.maximum(x - p["j_2"], 0) ** 2 + 70 * np.maximum(x - p["Xo"], 0) ** 4
        return parasitic + lift**2 / (np.pi * p["AR"] * oswald) + wave, lift, q

    def fuel_flow(self, mass, alt_m, mach=None, temp_k=None, climb_ms=0.0):
        """Fuel burnt in kg/s. `climb_ms` is the vertical speed in m/s."""
        p = self._p
        mach = np.asarray(self.mach if mach is None else mach, float)
        temp_k = temperature(alt_m) if temp_k is None else temp_k
        drag, _, q = self._drag_and_lift(mass, alt_m, mach, temp_k)
        tas = mach * sound_speed(temp_k)
        thrust = np.maximum(drag * q + mass * G * climb_ms / tas, 0) / q
        best = (1 + 0.55 * mach) / (1 + 0.55 * p["M_des"]) / (mach / p["M_des"]) ** 2 * p["CT_des"]
        x = thrust / best
        s = 1.3 * np.maximum(0.4 - mach, 0) - 0.43
        t = (s + 0.43) * 0.43
        low = x * (10 * (1 + 0.8 * s - 0.6027 * t) + x * (
            33.3333 * (-1 - 0.97 * s + 0.8281 * t) + x * 37.037 * (1 + s - 0.9163 * t)))
        high = 1 + s - t + x * (4 * t - 2 * s + x * (s - 6 * t + x * (4 * t - x * t)))
        efficiency = np.maximum(np.where(x < 0.3, low, high), 0.5) * p["eta_1"] / (1 + WEAR) * mach ** p["eta_2"]
        flow = thrust * q * tas / efficiency / FUEL_HEAT
        kft = np.asarray(alt_m) / 304.8 / 10
        idle = p["mf_idle_SLS_kg_s"] * (1 - 0.178 * kft + 0.0085 * kft**2)
        return np.maximum(flow, idle)

    def can_fly(self, mass, alt_m, mach):
        """Whether the wing could carry `mass` at all here. Bad position reports fail this."""
        lift = mass * G / (KAPPA / 2 * pressure(alt_m) * np.asarray(mach) ** 2 * self._p["Sref_m2"])
        most = np.where(np.asarray(alt_m) < 6100, 2.5, 1.5)  # flaps stay in above 20,000 ft
        return (lift < most) & (np.asarray(alt_m) < self.ceiling_ft * 0.3048 + 600)

    def can_hold(self, mass, alt_m):
        """Whether the wing can carry `mass` at this altitude with its usual margin."""
        p = self._p
        r = self.mach / p["M_des"]
        limit = p["CL_do"] * (13.272 - 42.262 * r + 49.883 * r**2 - 19.683 * r**3)
        lift = mass * G / (KAPPA / 2 * pressure(alt_m) * self.mach**2 * p["Sref_m2"])
        return (lift <= limit) & (np.asarray(alt_m) <= self.ceiling_ft * 0.3048 + 1)


@lru_cache(maxsize=1)
def fleet():
    with open(DATA / "aircraft.csv") as f:
        return {row["ICAO"]: Aircraft(row) for row in csv.DictReader(f)}


@lru_cache(maxsize=1)
def _synonyms():
    with open(DATA / "aircraft-synonyms.csv") as f:
        return {a: b for a, b in list(csv.reader(f))[1:]}


def aircraft(code):
    """The performance model for an ICAO type code, or None if there isn't one."""
    code = (code or "").upper()
    return fleet().get(_synonyms().get(code, code))
