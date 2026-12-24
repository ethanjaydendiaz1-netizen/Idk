#!/usr/bin/env bash
# 24-hour campaign (simulator only). Each step is resumable; a finished step (results.json present) is skipped.
cd "$(dirname "$0")/../.."
LOG=runs/campaign/queue.log
say() { echo "[$(date -u +%H:%M)] $*" | tee -a "$LOG"; }
while pgrep -f tmnf_v3/run.py >/dev/null; do sleep 60; done
if grep -q "^PROMOTE" runs/editions/tmnf_v3/stdout.txt 2>/dev/null && ! grep -q 'policy="runs/editions/tmnf/policy_v3.json"' velocity/editions.py; then
  python runs/campaign/point_default.py tmnf runs/editions/tmnf/policy_v3.json | tee -a "$LOG"
fi
say "tmnf_v3: $(tail -n 1 runs/editions/tmnf_v3/stdout.txt)"
run() { local name=$1; shift
  if [ -f "runs/campaign/$name/results.json" ]; then say "$name already done"; return; fi
  say "start $name"; python runs/campaign/round.py --name "$name" "$@" >> "runs/campaign/$name.out" 2>&1; say "end $name: $(tail -n 1 runs/campaign/$name.out)"; }
# 1. TM2020: two more seeds of the winning recipe (300 generations); pick the best of 4
run tm2020_r4 --edition tm2020 --seeds 2,3 --gens 300 --reuse runs/editions/tm2020_v3/s0_theta.npy,runs/editions/tm2020_v3/s1_theta.npy --fresh-lo 700213 --promote-to runs/editions/tm2020/policy_v4.json
# 2. TMNF: two more seeds of the 300-generation recipe; pick the best of 4
run tmnf_r4 --edition tmnf --seeds 2,3 --seed-offset 10 --gens 300 --reuse runs/editions/tmnf_v3/s0_theta.npy,runs/editions/tmnf_v3/s1_theta.npy --fresh-lo 700341 --promote-to runs/editions/tmnf/policy_v4.json
# 3. TM2020: bigger network (128x128): is capacity the limit?
run tm2020_wide --edition tm2020 --seeds 0,1 --seed-offset 20 --gens 300 --hidden 128,128 --fresh-lo 700405 --promote-to runs/editions/tm2020/policy_v5.json
# 4. TMNF: bigger network (128x128)
run tmnf_wide --edition tmnf --seeds 0,1 --seed-offset 20 --gens 300 --hidden 128,128 --fresh-lo 700277 --promote-to runs/editions/tmnf/policy_v5.json
say "campaign finished"
