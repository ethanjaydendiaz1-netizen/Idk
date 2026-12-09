"""Measured compute efficiency (spec 6.5). Everything here is measured on the machine it runs on; nothing is assumed."""
from __future__ import annotations
import os, time
import numpy as np
from .sim.vehicle import BatchSim, VehicleParams


def benchmark_throughput(world, vp=None, batch_sizes=(1, 8, 32, 128, 512), steps=200):
    vp = vp or VehicleParams()
    rows = []
    base = None
    for n in batch_sizes:
        sim = BatchSim(world, vp, n, 0.02, 1e9)
        sim.reset(u=30.0)
        z = np.zeros(n)
        t0 = time.perf_counter()
        for _ in range(steps):
            sim.step(z, np.ones(n), z)
        dt = time.perf_counter() - t0
        rate = n * steps / dt
        base = base or rate
        rows.append({"batch": n, "car_steps_per_s": rate, "speedup_vs_batch1": rate / base})
    return {"rows": rows, "cpu_count": os.cpu_count(), "gpu": "not used: NumPy CPU implementation (a JAX/torch port would be needed for GPU)",
            "realtime_factor_batch512": rows[-1]["car_steps_per_s"] * 0.02 / 1.0}
