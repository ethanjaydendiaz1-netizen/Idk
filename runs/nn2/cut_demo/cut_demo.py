import numpy as np, time, sys
from velocity.learning.nn2 import PolicySpec
from velocity.learning.nn_train2 import TrainConfig, DRConfig, train_es2, rollout_batch
from velocity.learning.evaluate import Scenarios
feat = sys.argv[1]
spec = PolicySpec(hidden=(32, 32), action_mode="analog", features=feat)
cfg = TrainConfig(spec=spec, generations=int(sys.argv[2]), popsize=48, sigma=0.08, lr=0.03, tracks_per_gen=1, scenarios=2, dr=DRConfig(enabled=False),
                  train_keys=("cut",), val_seeds=("cut",), val_every=10, workers=1, seed=0)
th, hist = train_es2(cfg, log=print)
o = rollout_batch(th[None], "cut", spec, Scenarios.make(4, seed=5), record=True)
tr = o["trace"][0]
print(feat, "finish", o["finished"][0], "times", np.round(o["time"][0], 2), "min y on first leg passes x=150 cut?", 
      bool(((np.abs(tr[:, 0] - 150) < 8) & (tr[:, 1] > 20) & (tr[:, 1] < 40)).any()))
np.save(f"/tmp/claude-0/s/845339425867/cut_{feat}.npy", th)
