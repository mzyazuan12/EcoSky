import time

import numpy as np
import pytest

from ecosky import feeds, live
from ecosky.weather import LEVELS_MB, Weather


def state(hex_id="abc123", lat=50.0, lon=0.0, alt=11000.0, speed=230.0, **kw):
    row = [hex_id, "TEST1   ", "Nowhere", 0, 0, lon, lat, alt, False, speed, 90.0, 0.0, None, alt, None, False, 0]
    for k, v in kw.items():
        row[getattr(live, k.upper())] = v
    return row


@pytest.fixture
def world(monkeypatch):
    """A calm, cold, dry sky with no warnings, and one A320."""
    air = np.zeros((2, len(LEVELS_MB), 181, 360, 4), np.float32)
    air[..., 2], air[..., 3] = 218, 20
    sky = Weather(np.array([0.0, 1e10]), air, np.zeros((2, 181, 360), np.float32), 0)
    monkeypatch.setattr(feeds.sky, "get", lambda wait=True: sky)
    monkeypatch.setattr(feeds.warnings, "get", lambda: [])
    monkeypatch.setattr(feeds.types, "get", lambda wait=True: {"hex": np.array([0xABC123], np.uint32), "type": np.array(["A320"]), "reg": np.array(["G-TEST"])})
    return sky


def snap(*rows):
    return live.Snapshot({"states": list(rows)}, 0.0)


def test_cruising_airliner_burns_a_believable_amount(world):
    assert 0.5 < snap(state()).fuel[0] < 0.9


@pytest.mark.parametrize("bad", [dict(speed=0.6), dict(alt=37826.0, speed=5.0), dict(alt=9114.0, speed=28.0), dict(alt=9144.0, speed=99.9)])
def test_impossible_reports_do_not_reach_the_fuel_total(world, bad):
    s = snap(state(**bad))
    assert np.isnan(s.fuel[0]) and s.summary()["fuel_kg_s"] == 0 and s.summary()["modelled"] == 0


def test_contrails_show_between_forecast_points(world):
    world.air[..., 3] = 100
    world.air[:, :, 40, :, 3] = 95  # one row of slightly drier air next to a saturated one
    assert snap(state(lat=50.4)).contrail[0]


def test_empty_and_half_empty_snapshots(world):
    assert snap().summary()["airborne"] == 0
    s = snap(state(alt=None, geo_alt=None), state(lat=None), state(speed=None), state(ground=True), state(callsign=None, squawk=None, country=None))
    assert s.summary()["on_ground"] == 1 and len(s.hex) == 2
    s.table()


def test_only_aircraft_close_to_a_path_count_as_traffic(world, monkeypatch):
    across_the_date_line = [[50, 170, 36000], [50, -170, 36000]]
    s = snap(state("000001", 50.7, 179.9), state("000002", 50.7, 179.9, alt=6000.0), state("000003", 45, 179.9), state("000004", 50, 0))
    monkeypatch.setattr(live, "snapshot", lambda: s)
    assert live.along(across_the_date_line) == ["000001"]
    monkeypatch.setattr(live, "snapshot", lambda: snap())
    assert live.along(across_the_date_line) == []


def test_an_expired_warning_puts_no_aircraft_in_danger(world, monkeypatch):
    warning = {"hazard": "TS", "base_ft": 0, "top_ft": 60000, "area": [[40, -10], [60, -10], [60, 10], [40, 10]]}
    monkeypatch.setattr(feeds.warnings, "get", lambda **k: [{**warning, "until": time.time() + 60}])
    assert snap(state()).danger[0]
    monkeypatch.setattr(feeds.warnings, "get", lambda **k: [{**warning, "until": time.time() - 60}])
    assert not snap(state()).danger[0]


def test_aircraft_show_before_the_wind_has_arrived(world, monkeypatch):
    def not_yet(wait=True):
        assert not wait, "the map would hang on the wind"
        raise feeds.FeedDown("still loading")

    monkeypatch.setattr(feeds.sky, "get", not_yet)
    table = snap(state()).table()
    assert table["hex"] == ["abc123"] and table["whole"] is False


def test_types_that_arrive_while_the_first_picture_is_built_are_not_missed(world, monkeypatch):
    ready = feeds.types.get()

    def lands_just_after(wait=True):
        monkeypatch.setattr(feeds.types, "get", lambda wait=True: ready)
        monkeypatch.setattr(feeds.types, "at", 1.0)
        raise feeds.FeedDown("still loading")

    monkeypatch.setattr(live, "_latest", None)
    monkeypatch.setattr(feeds.states, "get", lambda: {"states": [state()]})
    monkeypatch.setattr(feeds.types, "get", lands_just_after)
    assert not live.snapshot().whole
    assert live.snapshot().whole and live.snapshot().type.tolist() == ["A320"]


def test_a_position_is_never_newer_than_when_it_was_heard(world, monkeypatch):
    heard = {"hex": "abc123", "lat": 50.0, "lon": 0.0, "gs": 400, "alt_baro": 36000, "seen_pos": 2}
    clock, answers = [1000.0], [{"ac": [heard]}, feeds.requests.ConnectionError()]

    def ask(*a, **k):
        a = answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return a

    monkeypatch.setattr(feeds, "get_json", ask)
    monkeypatch.setattr(feeds.time, "time", lambda: clock[0])
    monkeypatch.setattr(feeds.area, "_known", {})
    assert live.nearby(50, 0, 100)[0]["at"] == 998
    clock[0] += 8  # remembered, not asked again
    assert live.nearby(50, 0, 100)[0]["at"] == 998
    clock[0] += 1200
    with pytest.raises(feeds.FeedDown):
        live.nearby(50, 0, 100)


def test_a_flight_is_featured_where_no_tracks_can_be_had(world, monkeypatch):
    def place(iata, lat, lon):
        return {"iata_code": iata, "name": iata, "municipality": iata, "latitude": lat, "longitude": lon}

    asked = []
    monkeypatch.setattr(feeds.types, "get", lambda wait=True: {"hex": np.array([0xABC123], np.uint32), "type": np.array(["B77W"]), "reg": np.array(["G-TEST"])})
    monkeypatch.setattr(feeds, "COPY", "https://example.com/states.json")
    monkeypatch.setattr(feeds, "get_json", lambda url, **k: asked.append(url) or {"ac": []})
    monkeypatch.setattr(feeds.callsign_route, "get", lambda c: {"origin": place("AAA", 50, -20), "destination": place("BBB", 50, 20)})
    monkeypatch.setattr(feeds.aircraft_info, "get", lambda h: None)
    monkeypatch.setattr(live.planner, "airports", lambda: {})
    monkeypatch.setattr(live, "snapshot", lambda: snap(state()))
    monkeypatch.setattr(live, "_featured", None)
    with monkeypatch.context() as down:
        down.setattr(feeds.callsign_route, "get", lambda c: None)
        assert live.featured() is None  # and it looks again next time
    f = live.featured()
    assert f["hex"] == "abc123" and f["flown"] == [] and f["burnt_kg"] is None
    assert not [url for url in asked if "opensky" in url]


def test_there_may_be_no_flight_to_feature(world, monkeypatch):
    monkeypatch.setattr(live, "snapshot", lambda: snap())
    monkeypatch.setattr(live, "_featured", None)
    assert live.featured() is None
