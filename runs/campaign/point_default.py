"""Point an edition's default policy at a promoted file (used after runs/editions/tmnf_v3, which predates round.py)."""
import os, re, sys
ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
ed, path = sys.argv[1], sys.argv[2]
assert os.path.exists(os.path.join(ROOT, path)), path
p = os.path.join(ROOT, "velocity", "editions.py")
src = open(p, encoding="utf-8").read()
new, n = re.subn(rf'("{ed}": Edition\(.*?policy=")([^"]+)(")', lambda m: m.group(1) + path + m.group(3), src, count=1, flags=re.S)
assert n == 1
open(p, "w", encoding="utf-8").write(new)
print(f"{ed} default -> {path}")
