import json
import threading
import time

import pytest

import app
from ecosky import agent, feeds, live, planner
from ecosky.feeds import Feed, FeedDown


@pytest.fixture
def client(world, monkeypatch):
    monkeypatch.setattr(planner, "airports", lambda: {
        "LHR": {"iata": "LHR", "lat": 51.4706, "lon": -0.4619}, "JFK": {"iata": "JFK", "lat": 40.6399, "lon": -73.7787}})
    return app.app.test_client()


def test_plans_three_routes(client):
    r = client.post("/api/routes", json={"origin": "lhr", "destination": "JFK"})
    assert r.status_code == 200
    routes = r.json["routes"]
    assert set(routes) == {"direct", "agent", "optimum"}
    assert routes["optimum"]["co2_kg"] == pytest.approx(routes["optimum"]["fuel_kg"] * 3.16, abs=3)


def test_an_agent_that_does_worse_is_not_recommended(client, monkeypatch):
    monkeypatch.setattr(agent, "plan", lambda route: route.fly(lambda i, j, level, mass: (1 if i < 10 else 0, 0)))
    r = client.post("/api/routes", json={"origin": "LHR", "destination": "JFK"}).json
    assert r["routes"]["agent"]["fuel_kg"] > r["routes"]["direct"]["fuel_kg"] and r["chosen"] == "direct"


@pytest.mark.parametrize("ask,status", [
    (None, 400), ([], 400), ({}, 400), ({"origin": "LHR", "destination": "???"}, 400), ({"origin": "LHR", "destination": 7}, 400),
    ({"origin": ["a", 1], "destination": "JFK"}, 400), ({"origin": [float("nan"), 1], "destination": "JFK"}, 400),
    ({"origin": "LHR", "destination": "JFK", "aircraft": "NOPE"}, 400), ({"origin": "LHR", "destination": "LHR"}, 422),
])
def test_bad_requests_are_refused_with_a_reason(client, ask, status):
    r = client.post("/api/routes", json=ask)
    assert r.status_code == status and r.json["error"]


@pytest.mark.parametrize("path,status", [("/api/flights/zzz", 400), ("/api/nearby?lat=x&lon=0", 400), ("/api/nearby", 400)])
def test_bad_addresses(client, path, status):
    assert client.get(path).status_code == status


def test_a_dead_source_is_a_503(client, monkeypatch):
    def dead():
        raise FeedDown("no")
    monkeypatch.setattr(feeds.states, "get", dead)
    r = client.get("/api/flights")
    assert r.status_code == 503 and "not answering" in r.json["error"]


def test_feed_keeps_its_last_answer_when_the_source_breaks():
    answers = [("good", 1.0), RuntimeError("down")]

    def load():
        a = answers.pop(0)
        if isinstance(a, Exception):
            raise a
        return a

    f = Feed(load, every=60)
    assert f.get() == "good"
    f._tried = 0  # as if a minute had passed, since a source isn't asked again sooner
    assert f.get() == "good"  # old by now, so this starts a refresh that fails
    time.sleep(0.05)
    assert f.get() == "good" and "down" in f.error and not answers


def test_feed_that_never_worked_is_not_hammered():
    calls = []

    def load():
        calls.append(1)
        raise ValueError("no")

    f = Feed(load, every=60)
    for _ in range(3):
        with pytest.raises(FeedDown):
            f.get()
    assert len(calls) == 1


def test_a_caller_that_cannot_wait_still_starts_the_download():
    go = threading.Event()
    f = Feed(lambda: (go.wait(5), ("wind", time.time()))[1], every=60)
    before = time.time()
    with pytest.raises(FeedDown):
        f.get(wait=False)
    assert time.time() - before < 1
    go.set()
    assert f.get() == "wind"


def test_a_host_that_pauses_between_requests_loads_before_it_answers(monkeypatch):
    monkeypatch.setattr(feeds, "HOLD", 5)
    answers = [("wind", 1.0), ("newer wind", time.time())]
    f = Feed(lambda: answers.pop(0), every=60)
    assert f.get(wait=False) == "wind"
    f._tried = 0  # as if a minute had passed
    assert f.get(wait=False) == "newer wind"


def test_a_slow_source_holds_an_answer_back_only_so_long(monkeypatch):
    monkeypatch.setattr(feeds, "HOLD", 0.05)
    arrived = threading.Event()
    f = Feed(lambda: (arrived.wait(5) and "wind", time.time()), every=60)
    before = time.time()
    with pytest.raises(FeedDown):
        f.get(wait=False)
    assert time.time() - before < 2
    arrived.set()
    assert f.get() == "wind"


def test_positions_that_are_hours_old_are_not_live(monkeypatch, tmp_path):
    monkeypatch.setattr(feeds, "CACHE", tmp_path)
    monkeypatch.setattr(feeds, "get_json", lambda *a, **k: {"time": time.time() - 86400, "states": [["yesterday"]]})
    with pytest.raises(ValueError):
        feeds.load_states()


def test_an_old_copy_of_the_positions_is_renewed(monkeypatch, tmp_path):
    posted, age, now = [], [60], [1e9]

    def post(url, **k):
        posted.append((url, k["headers"]["Authorization"]))
        raise feeds.requests.ConnectionError()  # asking may fail, and the old copy still counts

    monkeypatch.setattr(feeds, "CACHE", tmp_path)
    monkeypatch.setattr(feeds, "COPY", "https://example.com/states.json")
    monkeypatch.setattr(feeds, "RENEW", "https://example.com/renew")
    monkeypatch.setattr(feeds, "COPY_TOKEN", "zebra-box")
    monkeypatch.setattr(feeds, "_renewed", 0.0)
    monkeypatch.setattr(feeds.time, "time", lambda: now[0])
    monkeypatch.setattr(feeds, "get_json", lambda *a, **k: {"time": now[0] - age[0], "states": [["here"]]})
    monkeypatch.setattr(feeds.http, "post", post)
    feeds.load_states()
    assert posted == []
    now[0] += 1000
    age[0] = 1200
    assert feeds.load_states()[0]["states"] == [["here"]]
    feeds.load_states()  # asked a moment ago
    assert posted == [("https://example.com/renew", "Bearer zebra-box")]
    now[0] += 200
    age[0] = 86400
    with pytest.raises(ValueError):
        feeds.load_states()
    assert len(posted) == 2


def test_having_no_flight_to_feature_is_not_shared(client, monkeypatch):
    monkeypatch.setattr(live, "featured", lambda: None)
    assert "s-maxage" not in client.get("/api/featured").headers.get("Cache-Control", "")


def test_only_finished_answers_are_shared_between_visitors(client, monkeypatch):
    assert "s-maxage" in client.get("/api/flights").headers["Cache-Control"]
    assert "s-maxage" not in client.get("/api/flights/zzz").headers.get("Cache-Control", "")

    def loading(wait=True):
        raise FeedDown("still loading")
    monkeypatch.setattr(feeds.types, "get", loading)
    monkeypatch.setattr(live, "_latest", None)
    r = client.get("/api/flights")
    assert r.json["whole"] is False and "s-maxage" not in r.headers.get("Cache-Control", "")


def test_a_saved_report_is_as_old_as_what_it_says(monkeypatch, tmp_path):
    fresh = {"time": int(time.time()), "states": [["fresh"]]}
    monkeypatch.setattr(feeds, "CACHE", tmp_path)
    monkeypatch.setattr(feeds, "get_json", lambda *a, **k: fresh)
    saved = tmp_path / "states.json"
    saved.write_text(json.dumps({"time": time.time() - feeds.opensky_interval() - 1, "states": [["old"]]}))  # written just now
    assert feeds.load_states()[0] == fresh
    saved.write_text(json.dumps({"time": time.time() - 5, "states": [["recent"]]}))
    assert feeds.load_states()[0]["states"] == [["recent"]]


def test_half_an_opensky_account_is_no_account(monkeypatch):
    monkeypatch.setenv("OPENSKY_CLIENT_ID", "zebra-box")
    monkeypatch.delenv("OPENSKY_CLIENT_SECRET", raising=False)
    assert feeds.opensky_interval() == 900 and feeds._opensky_headers() == {}
    monkeypatch.setenv("OPENSKY_CLIENT_SECRET", "zebra-box")
    assert feeds.opensky_interval() == 90


def test_expired_warnings_are_not_shown(client, monkeypatch):
    area = [[40, -10], [60, -10], [60, 10], [40, 10]]
    both = [{"hazard": "TS", "where": where, "detail": "", "base_ft": 0, "top_ft": 60000, "until": time.time() + left, "area": area}
            for where, left in (("over", -60), ("still on", 3600))]
    monkeypatch.setattr(feeds.warnings, "get", lambda **k: both)
    assert [w["where"] for w in client.get("/api/warnings").json] == ["still on"]


def test_an_aircraft_that_is_still_climbing_is_refused(client):
    ask = {"origin": [51.4, -0.4], "destination": "JFK", "altitude_ft": 22000}
    r = client.post("/api/routes", json=ask)
    assert r.status_code == 400 and "25000" in r.json["error"]
    assert client.post("/api/routes", json={**ask, "altitude_ft": 25000}).status_code == 200


def test_many_visitors_cause_one_download():
    calls = []

    def load():
        calls.append(1)
        time.sleep(0.05)
        return "x", time.time()

    f = Feed(load, every=60)
    threads = [threading.Thread(target=f.get) for _ in range(8)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert len(calls) == 1
