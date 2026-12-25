"""Download past GFS forecasts to train and test the route agent on.

Training and test days never overlap: the test days are the 24th of each month,
the training days are the 3rd, 10th and 17th, so at least a week lies between them.
"""
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent.parent))
from ecosky.weather import Weather, fetch

HERE = Path(__file__).parent / "archive"
HOURS = [6, 12, 18]
MONTHS = [(2025, m) for m in range(12, 13)] + [(2026, m) for m in range(1, 12)]
DAYS = {"train": [3, 10, 17], "test": [24]}


def runs(split):
    return [int(datetime(y, m, d, 12 * (i % 2), tzinfo=timezone.utc).timestamp())
            for i, (y, m, d) in enumerate((y, m, d) for y, m in MONTHS for d in DAYS[split])]


def download(run):
    out = HERE / f"{run}.npz"
    if not out.exists():
        w = fetch(run, HOURS)
        np.save(HERE / f"{run}-air.npy", w.air)
        np.savez_compressed(out, times=w.times, storm=w.storm.astype(np.float16))
    return run


def load(split):
    days = []
    for run in runs(split):
        rest = np.load(HERE / f"{run}.npz")
        # Mapped from disk, so every training process shares one copy in memory.
        days.append(Weather(rest["times"], np.load(HERE / f"{run}-air.npy", mmap_mode="r"), rest["storm"].astype(np.float32), run))
    return days


if __name__ == "__main__":
    HERE.mkdir(exist_ok=True)
    with ThreadPoolExecutor(4) as pool:
        for run in pool.map(download, runs("train") + runs("test")):
            print(datetime.fromtimestamp(run, timezone.utc).date(), flush=True)
