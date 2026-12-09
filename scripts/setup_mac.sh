#!/usr/bin/env bash
# Sets up Project Velocity on macOS (Intel or Apple silicon). Needs Python 3.10+ (python.org installer or `brew install python`).
set -euo pipefail
cd "$(dirname "$0")/.."
PY="${PYTHON:-python3}"
"$PY" -c 'import sys; assert sys.version_info >= (3, 10), "Python 3.10+ required"'
"$PY" -m venv .venv
# shellcheck disable=SC1091
source .venv/bin/activate
python -m pip install --upgrade pip
pip install -e ".[dev]"
python -m pytest -q tests/test_core.py tests/test_learned_policy.py
python -m velocity status > /dev/null && echo "velocity CLI OK"
echo
echo "OK. Next:  source .venv/bin/activate"
echo "  python -m velocity learn --out runs/my_policy      # train a neural-network policy from scratch (a few minutes)"
echo "  python -m velocity learn-eval runs/my_policy/policy.json"
