"""Train the route agent with PPO on Ray RLlib, then save its network for the server.

    python train/archive.py     # real weather to learn in, about 360 MB
    python train/train.py       # writes ecosky/data/agent.npz
"""
import argparse
import logging
import sys
import time
from pathlib import Path

import numpy as np
import ray
from ray.rllib.algorithms.ppo import PPOConfig
from ray.rllib.core.rl_module.default_model_config import DefaultModelConfig

sys.path.insert(0, str(Path(__file__).parent.parent))
from ecosky import agent
from train.env import RouteEnv, Trips


def layers(algo):
    """The policy network as plain arrays: two hidden layers and the action scores."""
    state = {k: np.asarray(v.cpu() if hasattr(v, "cpu") else v) for k, v in algo.get_module().get_state().items()}
    body = sorted(k for k in state if "encoder" in k and "critic" not in k)
    head = sorted(k for k in state if k.startswith("pi."))
    weights = [k for k in body + head if k.endswith("weight")]
    return [(state[w], state[w.replace("weight", "bias")]) for w in weights]


def score(net, trips):
    """The share of the possible saving the agent finds, in clear weather and among made-up storms."""
    saved, possible = [], []
    for route, best in trips:
        total = route.direct.cost.sum()
        saved.append(100 * (1 - agent.plan(route, net).cost.sum() / total))
        possible.append(100 * (1 - best / total))
    clear, stormy = (np.sum(s) / np.sum(p) for s, p in zip(np.split(np.array(saved), 2), np.split(np.array(possible), 2)))
    return clear, stormy


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--minutes", type=float, default=60)
    args.add_argument("--workers", type=int, default=5)
    args = args.parse_args()

    # Picked from training weather, so the test days stay unseen until train/evaluate.py.
    check = []
    for storms in (False, True):
        practice = Trips("train", np.random.default_rng(7), extra_storms=storms)
        check += [(route, route.optimum().cost.sum()) for route in (practice.next() for _ in range(200))]

    ray.init(logging_level=logging.ERROR, object_store_memory=400 * 2**20, include_dashboard=False, runtime_env={"env_vars": {"PYTHONPATH": str(Path(__file__).parent.parent)}})
    steps = args.minutes * 60 * 1000 * args.workers  # about what the workers manage
    algo = (
        PPOConfig()
        .environment(RouteEnv)
        .env_runners(num_env_runners=args.workers, num_envs_per_env_runner=8, rollout_fragment_length="auto")
        .rl_module(model_config=DefaultModelConfig(fcnet_hiddens=[256, 256], fcnet_activation="tanh", vf_share_layers=False))
        .training(gamma=1.0, lambda_=0.5, train_batch_size_per_learner=40960, minibatch_size=2048, num_epochs=6,
                  lr=[[0, 5e-4], [steps, 2e-5]], entropy_coeff=[[0, 0.01], [steps * 0.8, 0.0005]],
                  clip_param=0.2, vf_clip_param=1000.0, vf_loss_coeff=0.01, grad_clip=0.5)
        .build_algo()
    )
    start, top = time.time(), -np.inf
    while time.time() - start < args.minutes * 60:
        result = algo.train()
        if result["training_iteration"] % 10:
            continue
        net = layers(algo)
        clear, stormy = score(net, check)
        share = (clear + stormy) / 2
        print(f"{(time.time() - start) / 60:5.1f} min  {result['num_env_steps_sampled_lifetime'] / 1e6:5.2f}M steps  "
              f"finds {clear:.0%} of what is possible, {stormy:.0%} among made-up storms", flush=True)
        if share > top:
            top = share
            np.savez(agent.MODEL, **{f"{n}{k}": a for k, wb in enumerate(net) for n, a in zip("wb", wb)})
    algo.stop()


if __name__ == "__main__":
    main()
