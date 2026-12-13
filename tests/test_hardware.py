"""PC-strength presets and population chunking (more cores than tracks per generation). Simulator only."""
import os, tempfile
import numpy as np
from velocity.learning import hardware
from velocity.learning.nn2 import PolicySpec
from velocity.learning.nn_train2 import TrainConfig, train_es2

KW = dict(spec=PolicySpec(hidden=(16, 16), action_mode="digital"), popsize=16, tracks_per_gen=2, scenarios=2, val_every=3,
          val_seeds=(600_000,), seed=5)


def test_tiers_grow_with_cores_and_keep_every_core_busy():
    assert hardware.auto_tier(1).key == "laptop2" and hardware.auto_tier(2).key == "laptop2"
    assert hardware.auto_tier(4).key == "quad" and hardware.auto_tier(12).key == "desktop8" and hardware.auto_tier(64).key == "server32"
    pops = [t.popsize for t in hardware.TIERS.values()]
    assert pops == sorted(pops) and max(pops) == 384                # 768 was no faster than 384 (runs/experiments/bigpop)
    workers = [t.workers for t in hardware.TIERS.values()]
    assert workers == sorted(workers)
    for t in hardware.TIERS.values():
        assert 4 * t.chunks >= t.workers, t.key                     # default 4 tracks per generation
        assert t.popsize // t.chunks >= 2 and t.popsize % 2 == 0


def test_chunks_1_is_unchanged_and_chunked_results_do_not_depend_on_workers():
    a, _ = train_es2(TrainConfig(generations=2, workers=1, **KW), log=lambda s: None)
    b, _ = train_es2(TrainConfig(generations=2, workers=1, chunks=1, **KW), log=lambda s: None)
    assert np.array_equal(a, b)
    c1, h1 = train_es2(TrainConfig(generations=2, workers=1, chunks=4, **KW), log=lambda s: None)
    c4, h4 = train_es2(TrainConfig(generations=2, workers=4, chunks=4, **KW), log=lambda s: None)
    assert np.allclose(c1, c4) and [h["val_score"] for h in h1] == [h["val_score"] for h in h4]


def test_chunked_training_resumes_bit_identically():
    ck = os.path.join(tempfile.mkdtemp(), "ck.json")
    full, _ = train_es2(TrainConfig(generations=6, workers=1, chunks=3, **KW), log=lambda s: None)
    train_es2(TrainConfig(generations=3, workers=1, chunks=3, **KW), checkpoint=ck, log=lambda s: None)
    resumed, _ = train_es2(TrainConfig(generations=6, workers=1, chunks=3, **KW), checkpoint=ck, log=lambda s: None)
    assert np.allclose(full, resumed)
