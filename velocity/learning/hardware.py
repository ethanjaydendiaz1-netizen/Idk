"""Training presets by PC strength: bigger populations for machines with more CPU cores.

A tier sets the ES population, the number of worker processes and how many tasks each track's population is split
into (TrainConfig.chunks). Training runs on the CPU only (NumPy); a GPU does not help.

Evidence (simulator only, docs/ENGINES.md "Learning efficiency round 3"):
- population 192 and 384 gave significantly faster held-out laps than 96 after the same number of generations;
- they use 2x and 4x the laps per generation, so a generation takes longer unless there are more cores.
- population 768 (runs/experiments/bigpop) was NOT faster than 384 at equal generations (nominal +0.11 s [-0.22, +0.40],
  2 seeds) and needs twice the laps; its validation score also peaked early (generation 40-50).
So the strong-PC tiers keep population 384 and spend the extra cores on speed: more chunks, so the same training
finishes sooner. `--popsize 768` (or more) still works if you want to experiment.

Wall-clock estimates use ~46 laps/s per core, measured over whole training runs on the cloud machine used for the
experiments (an Intel Mac core may be slower). They are estimates, not promises.
"""
from __future__ import annotations
import os
from dataclasses import dataclass, asdict

LAPS_PER_SEC_PER_CORE = 46.0           # measured over whole training runs (efficiency round 3: 115,200 laps in ~2,500 s on one core,
                                       # validation included). A finished policy alone reaches ~124 laps/s: its laps are shorter.
CHUNK_OVERHEAD = {1: 1.0, 2: 1.15, 4: 1.35, 8: 2.0}   # measured: 768 laps of population 384 split into 1/2/4/8 tasks on one core


@dataclass(frozen=True)
class Tier:
    key: str
    min_cores: int
    popsize: int
    workers: int
    chunks: int                          # tasks per track: tracks_per_gen * chunks >= workers keeps every core busy
    tested: str                          # what the evidence says about this population size
    note: str = ""

    def to_dict(self):
        return asdict(self)


TIERS = {
    "laptop2": Tier("laptop2", 2, 96, 2, 1, "tested (pop 96 = efficiency round 3 baseline)",
                    "Intel Mac / 2 cores. Recipe C was trained with this population."),
    "quad": Tier("quad", 4, 192, 4, 1, "tested: faster than 96 on held-out tracks, at 2x laps"),
    "desktop8": Tier("desktop8", 8, 384, 8, 2, "tested: faster than 96 on held-out tracks, at 4x laps"),
    "workstation16": Tier("workstation16", 16, 384, 16, 4, "pop 384 tested; 768 was no faster (bigpop), so extra cores buy speed",
                          "about 2x the wall-clock speed of desktop8 (estimate)"),
    "server32": Tier("server32", 32, 384, 32, 8, "pop 384 tested; extra cores buy speed (chunks of 48: more overhead per core)"),
}


def cores() -> int:
    try:
        return len(os.sched_getaffinity(0))
    except AttributeError:                 # macOS has no sched_getaffinity
        return os.cpu_count() or 1


def auto_tier(n_cores: int | None = None) -> Tier:
    """Largest tier whose core requirement the machine meets."""
    n = cores() if n_cores is None else n_cores
    best = TIERS["laptop2"]                # also the fallback for single-core machines
    for t in TIERS.values():
        if n >= t.min_cores and t.min_cores >= best.min_cores:
            best = t
    return best


def get(key: str) -> Tier:
    if key == "auto":
        return auto_tier()
    if key not in TIERS:
        raise KeyError(f"unknown PC tier {key!r}; choose from auto, {', '.join(TIERS)}")
    return TIERS[key]


def estimate(tier: Tier, generations: int, tracks_per_gen=4, scenarios=2, n_cores: int | None = None) -> dict:
    """Laps and a rough wall-clock time for a training run on this machine."""
    n = cores() if n_cores is None else n_cores
    used = max(1, min(n, tier.workers, tracks_per_gen * max(tier.chunks, 1)))
    laps = tier.popsize * tracks_per_gen * scenarios * generations
    over = CHUNK_OVERHEAD.get(tier.chunks, 1.0 + 0.125 * tier.chunks)
    return {"laps": laps, "cores_used": used, "hours_est": laps * over / (LAPS_PER_SEC_PER_CORE * used) / 3600.0}


def table(generations=300, n_cores: int | None = None) -> str:
    rows = [f"{'tier':14s} {'cores':>5s} {'pop':>5s} {'workers':>7s} {'chunks':>6s} {'laps':>10s} {'est. hours*':>11s}  evidence"]
    for t in TIERS.values():
        e = estimate(t, generations, n_cores=t.workers)
        h = e["hours_est"]
        rows.append(f"{t.key:14s} {t.min_cores:5d} {t.popsize:5d} {t.workers:7d} {t.chunks:6d} {e['laps']:10,d} {f'{h:.1f}-{3 * h:.1f}':>11s}  {t.tested}")
    rows.append("* range: the fast end is measured over the efficiency runs; recipe C's own run was ~3x slower per core. Slower CPUs take longer.")
    rows.append(f"  {generations} generations on a machine with the tier's core count; this machine has {cores() if n_cores is None else n_cores} cores "
                f"-> auto picks '{auto_tier(n_cores).key}'.")
    return "\n".join(rows)
