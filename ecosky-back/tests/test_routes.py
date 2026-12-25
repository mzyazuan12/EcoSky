import time

import numpy as np
import pytest

from ecosky import agent, geo, hazards
from ecosky.performance import aircraft
from ecosky.route import CannotFly, Route

LONDON, NEW_YORK = (51.4706, -0.4619), (40.6399, -73.7787)


def route(world, a=LONDON, b=NEW_YORK, code="B77W", hazard=None, **kw):
    return Route(aircraft(code), a, b, world, time.time(), hazard, **kw)


def test_distance_bearing_and_back():
    assert geo.haversine(*LONDON, *NEW_YORK) == pytest.approx(5540, abs=5)
    course = geo.bearing(*LONDON, *NEW_YORK)
    assert geo.destination(*LONDON, course, 5540)[0] == pytest.approx(NEW_YORK[0], abs=0.1)
    assert geo.haversine(0, 179.5, 0, -179.5) == pytest.approx(111.2, abs=0.2)


def test_direct_is_already_best_in_still_air(world):
    r = route(world)
    assert r.direct.km == pytest.approx(5540, rel=0.01)
    assert r.optimum().cost.sum() == pytest.approx(r.direct.cost.sum(), rel=0.002)


def test_wind_shifts_the_best_route_towards_it(world):
    # A 60 m/s wind blowing west, only north of 53 degrees.
    world.air[:, :, :37, :, 0] = -60
    r = route(world)
    best = r.optimum()
    assert best.fuel_kg < 0.95 * r.direct.fuel_kg
    assert r.path(best)[:, 0].max() > r.path(r.direct)[:, 0].max()


def test_optimum_goes_round_a_storm(world):
    lat, lon, _ = route(world).path(route(world).direct)[20]
    hours = world.storm
    y, x = np.meshgrid(np.arange(90, -91, -1), np.arange(360), indexing="ij")
    hours[:, geo.haversine(y, x, lat, lon) < 250] = 15000
    r = route(world)
    assert r.direct.storm_km > 300
    assert r.optimum().storm_km < 50


def test_best_cost_worked_out_ahead_is_what_the_flight_then_costs(world):
    # Storms nearly everywhere, so any slip between fuel and storm cost shows.
    world.storm[:, :, 20:340] = 15000
    r = route(world)
    ahead = r.solve()[1][0, r.direct.lateral[0], r.start]
    assert r.direct.storm_km > 3000
    assert r.optimum().cost.sum() == pytest.approx(ahead, rel=0.001)


def test_warning_area_blocks_only_its_heights_and_hours(world):
    now = time.time()
    area = [[45, 170], [55, 170], [55, -170], [45, -170]]  # across the date line
    w = {"area": area, "base_ft": 0, "top_ft": 35000, "until": now + 3600}
    lat, lon, clock = np.array([[50.0, 50.0]]), np.array([[179.0, 0.0]]), np.array([[now]])
    hit = hazards.blocker([w])(lat, lon, clock, np.array([33000, 37000]) * 0.3048)
    assert hit.tolist() == [[[True, False], [False, False]]]
    assert not hazards.blocker([w])(lat, lon, clock + 7200, np.array([10000.0])).any()


@pytest.mark.parametrize("a,b,code,why", [
    (LONDON, (51.5, 0.05), "A320", "climb and descent"),
    (LONDON, LONDON, "A320", "climb and descent"),
    ((1.36, 103.99), NEW_YORK, "A320", "too far"),
    ((0, 0), (0, 180), "A359", "too far"),
])
def test_trips_that_cannot_be_planned_say_why(world, a, b, code, why):
    with pytest.raises(CannotFly, match=why):
        route(world, a, b, code)


def test_aircraft_already_flying_does_not_climb_again(world):
    r = route(world, (50.0, -30.0), NEW_YORK, altitude_m=34000 * 0.3048)
    assert r.path(r.direct)[0][2] > 9000


def test_agent_flies_every_route_from_start_to_finish(world):
    for a, b in [(LONDON, NEW_YORK), ((-33.9, 151.2), (37.6, -122.4)), ((64.1, -21.9), (61.2, -150.0))]:
        r = route(world, a, b, "B789")
        flown = agent.plan(r)
        assert flown.lateral[0] == flown.lateral[-1] and np.isfinite(flown.fuel_kg)
        assert flown.cost.sum() >= r.optimum().cost.sum() * 0.9999  # nothing beats the exact answer
