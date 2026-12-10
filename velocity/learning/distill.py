"""Expert iteration: the optimisation engine teaches the learning engine (simulator).

One round:
  1. The current policy drives each training track from the nominal start (closed loop, recovery on).
  2. Segment input bruteforce (optimise/segment_bruteforce) improves that lap's inputs. A change is kept only if the
     whole lap gets faster.
  3. The improved inputs are replayed. At every tick the policy's own observation is recorded together with the improved
     command, so the labels are what the policy should have done in the state it would see.
  4. The policy is fitted to these (observation, command) pairs by supervised learning (behaviour cloning, numpy
     backprop), with an L2 anchor to the starting weights so it does not forget how to drive tracks without labels.
Repeat with the new policy. Held-out tracks are never used for labels.

The idea is the policy-improvement loop of expert iteration (Anthony et al. 2017) and AlphaZero, with bruteforce as
the improvement operator. Whether it helps a closed-loop policy on UNSEEN tracks is the open question; this module
measures it, it does not assume it.
"""
from __future__ import annotations

import numpy as np

from ..sim.vehicle import BatchSim, VehicleParams
from .evaluate import Scenarios
from .nn2 import PolicySpec, RouteFeaturesV2, to_controls2
from . import nn_train2
from ..optimise.segment_bruteforce import bruteforce


def replay_observations(world, feat: RouteFeaturesV2, vp: VehicleParams, actions: np.ndarray, spec: PolicySpec, dt: float):
    """Replay open-loop commands (T, 2) from the nominal start; returns the policy observation before each command (T', D),
    the commands actually applied (T', 2) and the finish time. Mirrors rollout_batch's feature bookkeeping (hold = 1)."""
    sim = BatchSim(world, vp, 1, dt, 1e9)
    sim.reset()
    st = RouteFeaturesV2.new_state(1)
    obs, act = [], []
    for t in range(len(actions)):
        if not sim.active.any():
            break
        o = feat.features(sim.x, sim.y, sim.psi, sim.u, sim.w, sim.r, sim.air, st, spec)
        a = actions[t:t + 1]
        obs.append(o[0]); act.append(a[0])
        st["prev"] = a.copy()
        idx = st["idx"]
        sim.step(*to_controls2(a))
        st["idx"], st["fresh"] = feat.locate(sim.x, sim.y, idx), True
    t_fin = float(sim.t_finish[0]) if sim.finished[0] else float("inf")
    return np.array(obs), np.array(act), t_fin


def expert_labels(theta, spec: PolicySpec, key, vp: VehicleParams, dt=0.02, recover=True, iters=10, K=24, seed=0):
    """(obs, improved commands, policy lap, refined lap) on one track, or None if the policy does not finish from the nominal start."""
    world, route, feat = nn_train2.track_for(key)
    r = nn_train2.rollout_batch(np.atleast_2d(theta), key, spec, Scenarios.make(1), None, vp=vp, dt=dt, recover=recover, record=True,
                                contact_w=4.0)
    t0 = float(r["time"][0][0])
    if not np.isfinite(t0):
        return None
    sim = BatchSim(world, vp, 1, dt, 1e9); sim.reset()
    res = bruteforce(world, vp, sim.snapshot(), r["trace"][0][:, 3:5], dt, iters_per_segment=iters, K=K,
                     digital=spec.action_mode == "digital", seed=seed)
    X, Y, t_rep = replay_observations(world, feat, vp, res.actions, spec, dt)
    if not np.isfinite(t_rep):
        return None
    return X, Y, t0, res.best_time


def _unpack(theta, spec: PolicySpec):
    out, off = [], 0
    for i, o in zip(spec.sizes[:-1], spec.sizes[1:]):
        W = theta[off: off + i * o].reshape(i, o); off += i * o
        b = theta[off: off + o]; off += o
        out.append((W, b))
    return out


def bc_loss_grad(theta, spec: PolicySpec, X, Y, theta0=None, anchor=0.0):
    """Mean squared error between the network's tanh outputs and the target commands, + anchor * mean((theta - theta0)^2).
    Returns (loss, gradient wrt theta). Exact backprop through the tanh MLP (matches nn2._forward_raw)."""
    if spec.symmetric:
        raise ValueError("behaviour cloning is implemented for non-symmetric networks")
    layers = _unpack(theta, spec)
    hs = [X]
    for k, (W, b) in enumerate(layers):
        hs.append(np.tanh(hs[-1] @ W + b))
    y = hs[-1]
    n = len(X)
    loss = float(np.mean(np.sum((y - Y) ** 2, 1)))
    d = 2.0 * (y - Y) / n * (1 - y ** 2)                 # dL/dz of the output layer
    grads = []
    for k in range(len(layers) - 1, -1, -1):
        W, b = layers[k]
        grads.append((hs[k].T @ d, d.sum(0)))
        if k:
            d = (d @ W.T) * (1 - hs[k] ** 2)
    g = np.concatenate([np.concatenate([gW.ravel(), gb]) for gW, gb in grads[::-1]])
    if theta0 is not None and anchor > 0:
        P = len(theta)
        loss += anchor * float(np.sum((theta - theta0) ** 2)) / P
        g = g + 2 * anchor * (theta - theta0) / P
    return loss, g


def fit_bc(theta0, spec: PolicySpec, X, Y, epochs=30, lr=1e-3, batch=512, anchor=1.0, seed=0, log=None):
    rng = np.random.default_rng(seed)
    th = np.array(theta0, float).copy()
    m, v, t = np.zeros_like(th), np.zeros_like(th), 0
    for ep in range(epochs):
        perm = rng.permutation(len(X))
        for i in range(0, len(X), batch):
            j = perm[i:i + batch]
            _, g = bc_loss_grad(th, spec, X[j], Y[j], theta0, anchor)
            t += 1
            m = 0.9 * m + 0.1 * g; v = 0.999 * v + 0.001 * g * g
            th -= lr * (m / (1 - 0.9 ** t)) / (np.sqrt(v / (1 - 0.999 ** t)) + 1e-8)
        if log and (ep == 0 or ep == epochs - 1):
            log(f"  bc epoch {ep + 1}: loss {bc_loss_grad(th, spec, X, Y)[0]:.4f}")
    return th


def label_agreement(theta, spec: PolicySpec, X, Y):
    """Share of ticks where the quantised policy command equals the label (both channels)."""
    from .nn2 import forward2, quantise
    q = quantise(forward2(np.atleast_2d(theta), X[None], spec)[0], spec.action_mode)
    return float(np.mean(np.all(np.isclose(q, Y), 1)))
