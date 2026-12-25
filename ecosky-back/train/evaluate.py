"""Measure the agent on days of weather it never saw, against the direct line and the exact best route.

    python train/evaluate.py    # writes ecosky/data/results.json, which the site shows
"""
import argparse
import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent.parent))
from ecosky import agent
from ecosky.performance import DATA
from ecosky.planner import airports
from train.env import Trips

BANDS = ((0, 3000), (3000, 7000), (7000, 20000))


def compare(flights):
    """Totals over a group of flights. EcoSky flies direct when the agent isn't cheaper, so "ecosky" is the better of
    the two on each flight, and "agent" is the agent left to itself."""
    total = {k: float(np.sum([f[k] for f in flights])) for k in flights[0] if k.endswith(("_kg", "_storm", "_min"))}
    saves = {k: round(100 * (1 - total[f"{k}_kg"] / total["direct_kg"]), 2) for k in ("agent", "ecosky", "best")}
    return {
        "flights": len(flights),
        "fuel_saved": saves,
        "agent_won": sum(f["agent"] > 0 for f in flights),
        "storm_km": {k: round(total[f"{k}_storm"]) for k in ("direct", "agent", "ecosky", "best")},
        "minutes": {k: round(total[f"{k}_min"] / len(flights), 1) for k in ("direct", "agent", "ecosky", "best")},
    }


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--flights", type=int, default=1000)
    count = args.parse_args().flights

    # Real storms only: the made-up ones are for training.
    trips = Trips("test", np.random.default_rng(2026), extra_storms=False)
    names = {(a["lat"], a["lon"]): a["iata"] for a in airports().values()}
    flights = []
    for _ in range(count):
        route = trips.next()
        direct, learned, best = route.direct, agent.plan(route), route.optimum()
        base = direct.cost.sum()
        saves = 100 * (1 - learned.cost.sum() / base)
        used = learned if saves > 0 else direct
        flights.append({
            "from": names[tuple(route.origin)], "to": names[tuple(route.destination)], "aircraft": route.plane.name, "km": round(route.km), "day": int(route.depart),
            "agent": round(float(saves), 2), "best": round(float(100 * (1 - best.cost.sum() / base)), 2),
            **{f"{n}_{k}": round(float(v), 1) for n, f in (("direct", direct), ("agent", learned), ("ecosky", used), ("best", best))
               for k, v in (("kg", f.fuel_kg), ("storm", f.storm_km), ("min", f.minutes))},
        })
    shown = ("from", "to", "aircraft", "km", "day", "agent", "best")
    results = {
        "days": len(trips.days), "all": compare(flights),
        "share_of_possible": round(100 * float(np.mean([max(f["agent"], 0) for f in flights]) / np.mean([f["best"] for f in flights])), 1),
        "bands": [{"from_km": a, "to_km": b, **compare(group)} for a, b in BANDS if (group := [f for f in flights if a <= f["km"] < b])],
        "flights": [{k: f[k] for k in shown} for f in flights],
    }
    (DATA / "results.json").write_text(json.dumps(results, separators=(",", ":")) + "\n")
    print(json.dumps({k: v for k, v in results.items() if k != "flights"}, indent=2))


if __name__ == "__main__":
    main()
