"""Compact CMA-ES (Hansen's tutorial formulation). Chosen for the line/route search problem because the
objective is low-dimensional (~15-40), noisy-but-smooth, non-differentiable, and every evaluation is a
full-lap simulation. See docs/ALGORITHMS.md for the PPO/SAC/TD3/ES comparison."""
from __future__ import annotations
import json, os
import numpy as np


class CMAES:
    def __init__(self, x0, sigma0=0.25, popsize=None, seed=0):
        self.n = len(x0)
        n = self.n
        self.rng = np.random.default_rng(seed)
        self.mean = np.array(x0, float)
        self.sigma = sigma0
        self.lam = popsize or 4 + int(3 * np.log(n))
        self.mu = self.lam // 2
        w = np.log(self.mu + 0.5) - np.log(np.arange(1, self.mu + 1))
        self.w = w / w.sum()
        self.mueff = 1.0 / np.sum(self.w ** 2)
        self.cc = (4 + self.mueff / n) / (n + 4 + 2 * self.mueff / n)
        self.cs = (self.mueff + 2) / (n + self.mueff + 5)
        self.c1 = 2 / ((n + 1.3) ** 2 + self.mueff)
        self.cmu = min(1 - self.c1, 2 * (self.mueff - 2 + 1 / self.mueff) / ((n + 2) ** 2 + self.mueff))
        self.damps = 1 + 2 * max(0, np.sqrt((self.mueff - 1) / (n + 1)) - 1) + self.cs
        self.chiN = np.sqrt(n) * (1 - 1 / (4 * n) + 1 / (21 * n * n))
        self.pc, self.ps = np.zeros(n), np.zeros(n)
        self.C, self.B, self.D = np.eye(n), np.eye(n), np.ones(n)
        self.gen = 0
        self.best_x, self.best_f = self.mean.copy(), np.inf

    _ARR = ("mean", "pc", "ps", "C", "B", "D", "best_x")

    def state_dict(self) -> dict:
        d = {k: getattr(self, k).tolist() for k in self._ARR}
        d.update(sigma=float(self.sigma), gen=int(self.gen), best_f=float(self.best_f), rng=self.rng.bit_generator.state)
        return d

    def load_state_dict(self, d: dict):
        for k in self._ARR:
            setattr(self, k, np.array(d[k], float))
        self.sigma, self.gen, self.best_f = d["sigma"], d["gen"], d["best_f"]
        self.rng.bit_generator.state = d["rng"]

    def ask(self):
        z = self.rng.standard_normal((self.lam, self.n))
        y = (z * self.D) @ self.B.T
        return self.mean + self.sigma * y

    def tell(self, X, f):
        f = np.asarray(f, float)
        order = np.argsort(f)
        if f[order[0]] < self.best_f:
            self.best_f, self.best_x = float(f[order[0]]), X[order[0]].copy()
        xs = X[order[: self.mu]]
        old = self.mean
        self.mean = self.w @ xs
        yw = (self.mean - old) / self.sigma
        invsqrt = self.B @ np.diag(1 / self.D) @ self.B.T
        self.ps = (1 - self.cs) * self.ps + np.sqrt(self.cs * (2 - self.cs) * self.mueff) * invsqrt @ yw
        hsig = np.linalg.norm(self.ps) / np.sqrt(1 - (1 - self.cs) ** (2 * (self.gen + 1))) / self.chiN < 1.4 + 2 / (self.n + 1)
        self.pc = (1 - self.cc) * self.pc + hsig * np.sqrt(self.cc * (2 - self.cc) * self.mueff) * yw
        art = (xs - old) / self.sigma
        self.C = ((1 - self.c1 - self.cmu) * self.C
                  + self.c1 * (np.outer(self.pc, self.pc) + (1 - hsig) * self.cc * (2 - self.cc) * self.C)
                  + self.cmu * (art.T * self.w) @ art)
        self.sigma *= np.exp((self.cs / self.damps) * (np.linalg.norm(self.ps) / self.chiN - 1))
        self.sigma = float(np.clip(self.sigma, 1e-4, 1.0))
        self.C = (self.C + self.C.T) / 2
        d2, self.B = np.linalg.eigh(self.C)
        self.D = np.sqrt(np.maximum(d2, 1e-20))
        self.gen += 1


def _atomic_json(path, obj):
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f)
        f.flush(); os.fsync(f.fileno())
    os.replace(tmp, path)


def minimize(fn, x0, sigma0=0.25, popsize=None, generations=50, seed=0, clip=(0.0, 1.0), callback=None,
             checkpoint=None, checkpoint_every=1):
    """fn takes (lam, n) array -> (lam,) fitness. Candidates are clipped into `clip` before evaluation.
    If `checkpoint` (a path) is given the full optimiser state (including RNG) is saved atomically every
    `checkpoint_every` generations and, if the file already exists, the run RESUMES from it."""
    es = CMAES(x0, sigma0, popsize, seed)
    hist = []
    if checkpoint and os.path.exists(checkpoint):
        try:
            with open(checkpoint) as f:
                ck = json.load(f)
            es.load_state_dict(ck["es"]); hist = ck["hist"]
        except (OSError, ValueError, KeyError):
            es, hist = CMAES(x0, sigma0, popsize, seed), []      # corrupt checkpoint: start clean, never crash
    for g in range(es.gen, generations):
        X = es.ask()
        Xc = np.clip(X, *clip) if clip else X
        f = fn(Xc)
        es.tell(Xc, f)
        hist.append(float(es.best_f))
        if checkpoint and (es.gen % checkpoint_every == 0):
            _atomic_json(checkpoint, {"es": es.state_dict(), "hist": hist})
        if callback:
            callback(g, es, f)
    return es.best_x, es.best_f, hist
