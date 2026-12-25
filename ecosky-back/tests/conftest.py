import time

import numpy as np
import pytest

from ecosky import feeds, live
from ecosky.weather import LEVELS_MB, Weather


@pytest.fixture
def world(monkeypatch):
    """A calm, cold, dry sky with no warnings, and one known A320. No test touches the network."""
    air = np.zeros((2, len(LEVELS_MB), 181, 360, 4), np.float32)
    air[..., 2], air[..., 3] = 218, 20
    now = time.time()
    sky = Weather(np.array([now - 3600, now + 30 * 3600]), air, np.zeros((2, 181, 360), np.float32), 0)
    monkeypatch.setattr(feeds.sky, "get", lambda wait=True: sky)
    monkeypatch.setattr(feeds.warnings, "get", lambda: [])
    monkeypatch.setattr(feeds.states, "get", lambda: {"states": []})
    monkeypatch.setattr(live, "_latest", None)
    monkeypatch.setattr(feeds.types, "get", lambda wait=True: {"hex": np.array([0xABC123], np.uint32), "type": np.array(["A320"]), "reg": np.array(["G-TEST"])})
    monkeypatch.setattr(feeds.forecast, "ask", lambda places: None)
    monkeypatch.setattr(feeds.http, "get", lambda *a, **k: pytest.fail("a test tried to use the network"))
    return sky
