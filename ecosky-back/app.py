"""EcoSky's API. Start it with `python app.py`."""
import gzip
import json
import logging
import os
import re

from flask import Flask, Response, jsonify, request

from ecosky import feeds, live, planner
from ecosky.performance import aircraft
from ecosky.route import CannotFly

app = Flask(__name__)
app.json.sort_keys = False


class BadRequest(ValueError):
    pass


@app.errorhandler(BadRequest)
@app.errorhandler(CannotFly)
def refuse(e):
    return jsonify(error=str(e)), 422 if isinstance(e, CannotFly) else 400


@app.errorhandler(feeds.FeedDown)
def source_down(e):
    app.logger.warning("source down: %s", e)
    return jsonify(error="A live data source is not answering. Try again in a minute."), 503


# Seconds a shared cache in front of the server may keep an answer, and how much longer it may
# hand out the old one while it asks for a new one.
SHARED = {"/api/flights": (30, 600), "/api/featured": (60, 600), "/api/sky": (600, 3600), "/api/warnings": (120, 600),
          "/api/airports": (86400, 86400), "/api/aircraft": (86400, 86400), "/api/results": (86400, 86400)}


@app.after_request
def share(response):
    if request.path in SHARED and response.status_code == 200 and "Cache-Control" not in response.headers:
        fresh, stale = SHARED[request.path]
        response.headers["Cache-Control"] = f"public, max-age=0, s-maxage={fresh}, stale-while-revalidate={stale}"
    return response


@app.after_request
def squeeze(response):
    if "gzip" in request.headers.get("Accept-Encoding", "") and response.status_code == 200 and (response.content_length or 0) > 2000:
        response.set_data(gzip.compress(response.get_data(), 5))
        response.headers["Content-Encoding"] = "gzip"
        response.headers["Vary"] = "Accept-Encoding"
    return response


@app.get("/api/status")
def status():
    return jsonify({name: feed.status() for name, feed in feeds.FEEDS.items()})


@app.get("/api/flights")
def flights():
    table = live.snapshot().table()
    headers = None if table["whole"] else {"Cache-Control": "no-store"}
    return Response(json.dumps(table, separators=(",", ":")), headers=headers, mimetype="application/json")


@app.get("/api/flights/<hex_id>")
def flight(hex_id):
    if not re.fullmatch(r"[0-9a-f]{6}", hex_id.lower()):
        raise BadRequest("An aircraft address is six characters, 0-9 and a-f")
    found = live.flight(hex_id.lower())
    return jsonify(found) if found else (jsonify(error="That aircraft is not in the air right now"), 404)


@app.get("/api/featured")
def featured():
    found = live.featured()
    return jsonify(found), {} if found else {"Cache-Control": "no-store"}


@app.get("/api/nearby")
def nearby():
    lat, lon = _place([request.args.get("lat"), request.args.get("lon")])
    return jsonify(live.nearby(lat, lon, _number(request.args.get("nm", 250), "nm", 1, 250)))


@app.get("/api/sky")
def sky():
    return Response(json.dumps(planner.sky_map(), separators=(",", ":")), mimetype="application/json")


@app.get("/api/warnings")
def warnings():
    return jsonify(feeds.in_force())


@app.get("/api/airports")
def airports():
    return Response(json.dumps(list(planner.airports().values()), separators=(",", ":")), mimetype="application/json")


@app.get("/api/aircraft")
def aircraft_types():
    return jsonify(planner.types())


@app.get("/api/results")
def results():
    return jsonify(planner.measured())


@app.post("/api/routes")
def routes():
    """{"origin": "LHR" or [lat, lon], "destination": ..., "aircraft": "B77W", "altitude_ft": 35000 if already cruising}"""
    ask = request.get_json(silent=True)
    if not isinstance(ask, dict):
        raise BadRequest("Send a JSON object with an origin and a destination")
    origin, destination = _where(ask.get("origin"), "origin"), _where(ask.get("destination"), "destination")
    code, height = ask.get("aircraft"), ask.get("altitude_ft")
    if code is not None and (not isinstance(code, str) or not aircraft(code)):
        raise BadRequest("There is no fuel model for that aircraft type")
    if height is not None:
        height = _number(height, "altitude_ft", 25000, 60000)
    planned = planner.plan(origin, destination, code, height)
    for route in planned["routes"].values():
        route["traffic"] = live.along(route["path"])
    return jsonify(planned)


def _where(value, name):
    if isinstance(value, str):
        found = planner.airports().get(value.strip().upper())
        if not found:
            raise BadRequest(f"There is no airport with the code {value.strip()[:8]!r} in the {name}")
        return found["lat"], found["lon"]
    if isinstance(value, list) and len(value) == 2:
        return _place(value)
    raise BadRequest(f"The {name} must be an airport code or [latitude, longitude]")


def _place(pair):
    return _number(pair[0], "latitude", -90, 90), _number(pair[1], "longitude", -180, 180)


def _number(value, name, low, high):
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise BadRequest(f"The {name} must be a number") from None
    if not low <= number <= high:  # also refuses NaN
        raise BadRequest(f"The {name} must be between {low} and {high}")
    return number


if __name__ == "__main__":
    from waitress import serve
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    port = int(os.environ.get("PORT", 4000))
    print(f"EcoSky API on http://localhost:{port}", flush=True)
    serve(app, host=os.environ.get("HOST", "127.0.0.1"), port=port, threads=12)
