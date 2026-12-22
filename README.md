# EcoSky

Live air traffic on a 3D globe, with a reinforcement learning agent that looks for routes that burn less fuel.

Flight positions come from the [OpenSky Network](https://opensky-network.org). A Flask backend refreshes and cleans them on a schedule, and a Next.js front end draws them with Three.js.

## The route agent

`ecosky-back/ai_model/rl_env.py` is a Gymnasium environment written for this project. At each step the agent changes heading, throttle and altitude. The reward falls with distance to the destination, fuel used, time inside a storm and distance from a 10 km cruising altitude. Training runs on Ray RLlib.

The flight physics are simplified. Treat the fuel and CO2 figures as output from a prototype, not as estimates for real aircraft.

## Run it

Backend, on port 4000:

```sh
cd ecosky-back
pip install -r requirements.txt
export OPENSKY_USERNAME=... OPENSKY_PASSWORD=...
cd ai_model && python app.py
```

Front end, on port 3000:

```sh
cd ecosky-front
npm install
npm run dev
```

## API

`GET /flights/all` returns the current flights.

`flight_optimizer.py` also defines `POST /optimize`, which takes `{"start": [lat, lon], "end": [lat, lon], "weather": "storm"}` and returns a path with fuel and CO2 estimates. Its blueprint is not registered in `app.py` yet, so register it there before calling it.
