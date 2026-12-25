"""The learned route agent: what it sees, and the small neural network that decides.

It was trained with PPO (see train/). Here it is only two matrix multiplications
and a pick, so the server needs neither Ray nor PyTorch.
"""
from functools import lru_cache
from pathlib import Path

import numpy as np

from .route import CLIMBS, LEVELS_M, SIDE, STAGES, STORM_COST, TURNS, WIDTH, height_fuel, reach

MODEL = Path(__file__).parent / "data" / "agent.npz"
AHEAD = np.array([1, 2, 4, 7, 11, 16, 23, 31])  # stages it looks ahead
ACROSS = np.array([-12, -8, -5, -2, 0, 2, 5, 8, 12])  # lateral steps to either side
ACTIONS = [(int(t), int(c)) for t in TURNS for c in CLIMBS]
SIZE = 2 * len(AHEAD) * len(ACROSS) + 2 * len(AHEAD) + len(ACTIONS) + 6
_BAD = 0.5  # stands for "can't go there": as costly as a storm
_PAD = int(ACROSS.max())


class View:
    """What the agent sees of one route: how dear the sky is, near and far, against flying direct."""

    def __init__(self, route):
        self.route = route
        masses = route.direct.mass
        flow = np.stack([route.flow(m) for m in masses])[:, None]
        self.stage_cost = float(route.direct.cost.mean())
        ahead = flow * route.warmth[:, :, 2] * route.seconds[:, :, 2] * (1 + STORM_COST * route.storm[:, :, 2])
        ahead = np.clip(ahead / self.stage_cost - 1, -_BAD, _BAD)
        holds = np.stack([route.plane.can_hold(m, LEVELS_M) for m in masses])
        ahead = np.where(holds[:, None], ahead, _BAD)
        self.ahead = np.pad(ahead, ((0, 0), (_PAD, _PAD), (0, 0)), constant_values=_BAD)
        self.best = self.ahead.min(-1)

    def at(self, i, j, level, mass):
        route = self.route
        rows = np.minimum(i + AHEAD, STAGES - 1)[:, None]
        columns = j + _PAD + ACROSS
        lo, hi = reach(i + 1)
        to = np.clip(j + TURNS, lo, hi) - j + 2
        burn = route.flow(mass) * route.warmth[i, j, to] * route.seconds[i, j, to] * (1 + STORM_COST * route.storm[i, j, to])
        now = np.full((len(TURNS), len(CLIMBS)), _BAD)
        for c, climb in enumerate(CLIMBS):
            new = level + climb
            if 0 <= new < len(LEVELS_M) and (climb <= 0 or route.plane.can_hold(mass, LEVELS_M[new])):
                now[:, c] = (burn[:, new] + height_fuel(mass, LEVELS_M[new] - LEVELS_M[level])) / self.stage_cost - 1
        state = [i / STAGES, (j - SIDE) / SIDE, level / len(LEVELS_M), min(1, 2 * (STAGES - i) / SIDE) - abs(j - SIDE) / SIDE,
                 route.km / 15000, (mass - route.plane.oew) / (route.plane.mtow - route.plane.oew)]
        here = self.ahead[rows, columns, level]
        up_down = [self.ahead[rows[:, 0], j + _PAD, k] if 0 <= k < len(LEVELS_M) else np.full(len(AHEAD), _BAD) for k in (level - 1, level + 1)]
        # Most moves differ by a fraction of a percent, so they are shown against the cheapest one and magnified.
        moves = np.clip(50 * (now - now.min()), 0, 5)
        return np.concatenate([5 * here.ravel(), 5 * self.best[rows, columns].ravel(), 5 * np.concatenate(up_down), moves.ravel(), state]).astype(np.float32)


@lru_cache(maxsize=1)
def _layers():
    with np.load(MODEL) as f:
        return [(f[f"w{k}"], f[f"b{k}"]) for k in range(len(f.files) // 2)]


def decide(seen, layers=None):
    """The action the network likes best."""
    *hidden, (w, b) = layers or _layers()
    x = seen
    for hw, hb in hidden:
        x = np.tanh(hw @ x + hb)
    return ACTIONS[int((w @ x + b).argmax())]


def plan(route, layers=None):
    """Let the agent fly the route."""
    view = View(route)
    return route.fly(lambda i, j, level, mass: decide(view.at(i, j, level, mass), layers))
