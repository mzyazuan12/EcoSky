<div align="center">

<img src="ecosky-front/src/app/icon.svg" width="200" alt="EcoSky logo: a curved route beside the straight one, over the Earth">

# EcoSky

**See every aircraft in the air, and find a route that burns less fuel.**

A 3D globe shows live flights and how much fuel each one is burning.<br>
Pick two airports and a trained agent looks for a cheaper way through today's wind and storms.

[![Licence: MIT](https://img.shields.io/badge/licence-MIT-ff8a3c?style=flat-square)](LICENSE)
![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-1b2f63?style=flat-square)
![Node 22+](https://img.shields.io/badge/node-22%2B-1b2f63?style=flat-square)

<a href="#get-started"><img src="https://img.shields.io/badge/Get_started-ff8a3c?style=for-the-badge" height="40" alt="Get started"></a>
<a href="https://ecosky-live.vercel.app"><img src="https://img.shields.io/badge/Open_the_site-1b2f63?style=for-the-badge" height="40" alt="Open the site"></a>
<a href="#how-good-is-the-agent"><img src="https://img.shields.io/badge/Results-1b2f63?style=for-the-badge" height="40" alt="Results"></a>

<img src="docs/hero.jpg" width="1000" alt="The EcoSky home page: thousands of aircraft glowing over North America">

<sub>The home page on 25 December 2026, with 5,987 aircraft in the air.</sub>

</div>

## What it does

- **Tracks live flights.** Positions, height and speed come from OpenSky, types and registrations from tar1090-db. EcoSky adds the fuel burnt, the CO₂, whether the aircraft is leaving a lasting trail, and whether it is inside a forecast storm or an official warning area.
- **Follows one aircraft.** Click it to see its route, the time left, the fuel it is burning and any warning it is inside.
- **Shows the sky.** Wind, tall storms and trail-forming air come from the NOAA forecast. Warnings for thunderstorms, turbulence, ice and ash come from the Aviation Weather Center.
- **Plans a route.** The agent's route is shown next to the shortest line and the best route an exact search can find, with fuel, time, storms, trails and traffic for all three.

<img src="docs/plan.jpg" width="1000" alt="A planned route from London to New York beside the shortest line and the best possible route">

## Get started

Open **[ecosky-live.vercel.app](https://ecosky-live.vercel.app)**, or run it on your own computer, which also shows the track each aircraft has flown and the fuel it has burnt so far.

You need [Python](https://www.python.org/downloads/) 3.11 or newer and [Node.js](https://nodejs.org) 22 or newer.

```sh
git clone https://github.com/mzyazuan12/EcoSky.git && cd EcoSky && ./start.sh
```

Open <http://localhost:3000>. The first start installs what is missing. Aircraft appear within seconds and the wind takes up to a minute.

No account is needed. OpenSky then allows a new picture of the whole sky every 15 minutes, and aircraft move along their headings in between. With a free [OpenSky](https://opensky-network.org) API client it is every 90 seconds:

```sh
OPENSKY_CLIENT_ID=... OPENSKY_CLIENT_SECRET=... ./start.sh
```

## How the agent works

A trip is cut into 40 stages. At each one the agent can move sideways off the shortest line and change height between 29,000 and 41,000 feet. It sees the wind, storms and fuel cost ahead of it, and learned with PPO on archived NOAA forecasts, using Gymnasium, Ray RLlib and PyTorch. Every kilometre inside a storm costs it half as much fuel again.

Fuel comes from the [Poll–Schumann model](ecosky-back/ecosky/data/NOTICE), which covers 68 aircraft types. If the agent's route isn't better than the shortest line, EcoSky recommends the shortest line and says so.

## How good is the agent?

Over 1,000 random flights through 12 days of past weather it was never trained on, EcoSky's routes burnt **0.9% less fuel** than the shortest line. The best routes on the same grid would have saved 1.2%. The distance flown through forecast storms fell by 91%. The agent beat the shortest line on 827 of the 1,000 flights.

| Distance | Flights | EcoSky saves | Best possible |
| --- | ---: | ---: | ---: |
| Under 3,000 km | 228 | 0.2% | 0.2% |
| 3,000 to 7,000 km | 418 | 0.5% | 0.7% |
| Over 7,000 km | 354 | 1.2% | 1.5% |
| **All** | **1,000** | **0.9%** | **1.2%** |

Savings on one flight can be much larger when the wind is strong, and are often close to zero when it isn't.

## Good to know

- Savings are against the shortest line. Airlines already plan around the wind, so this is not a saving against what they fly today.
- Air traffic control, closed airspace and airway fees aren't in the model. EcoSky counts aircraft near a route, but the agent doesn't steer around them.
- Coverage depends on volunteers' receivers, so there are gaps over oceans and parts of Africa and Asia.
- OpenSky, adsb.lol, adsbdb and Open-Meteo each have their own terms, and some don't allow commercial use.
- **Never use EcoSky to fly.**

<img src="docs/live.jpg" width="1000" alt="The live map with storms and warning areas switched on">

## Privacy

EcoSky has no accounts, cookies or tracking. Your browser talks only to the copy of EcoSky you opened, and that copy asks the public sources above for data. If you run it yourself, the API listens only on your own computer. The public site runs on Vercel, which handles visits under [its own privacy notice](https://vercel.com/legal/privacy-notice).

## Development

```sh
cd ecosky-front && npm run check                       # types, lint and tests
cd ecosky-back && .venv/bin/pip install -r requirements-dev.txt && .venv/bin/python -m pytest
```

The public site is two Vercel projects, one for each folder. OpenSky doesn't answer Vercel, so [a GitHub job](.github/workflows/positions.yml) saves its positions to the `live` branch and the server reads them from there. GitHub often skips scheduled runs, so the server also starts the job itself when someone visits and the positions are over 15 minutes old. These settings make that work:

| Folder | Setting | Value |
| --- | --- | --- |
| `ecosky-front` | `ECOSKY_API` | the address of the server |
| `ecosky-back` | `ECOSKY_STATES` | the address of the saved positions |
| `ecosky-back` | `ECOSKY_RENEW` | the address that starts the job |
| `ecosky-back` | `ECOSKY_TOKEN` | a GitHub token that may only run this repository's actions |
| `ecosky-back` | `ECOSKY_CACHE` | a folder it may write to, such as `/tmp/ecosky` |

After a change, run `vercel deploy --prod` in the folder you changed.

To train the agent yourself, which takes about an hour on a laptop:

```sh
cd ecosky-back
.venv/bin/pip install -r train/requirements.txt
.venv/bin/python train/archive.py     # downloads 48 days of past weather, about 360 MB
.venv/bin/python train/train.py
.venv/bin/python train/evaluate.py    # writes the numbers the site shows
```

EcoSky started at TAMUhack 2025.

## Licence

[MIT](LICENSE). Aircraft data is from pycontrails under Apache 2.0, and airports are from OurAirports in the public domain.
