"""Research dashboard (spec 7.5). Every figure is read from the persisted store; anything without data says 'no data'.
No simulated activity, no placeholder numbers. Static HTML (self-contained); `serve()` regenerates it per request."""
from __future__ import annotations
import base64, html, os, struct, sys, time, zlib
try:
    import resource                      # Unix only; Windows has no `resource` module
except ImportError:
    resource = None
import numpy as np
from .research.store import ResearchStore, read_checked_json, CorruptRecord
from .research.vault import ChampionVault
from .sim import tracks
from .integration.base import capability_matrix

E = html.escape


def png_bytes(rgb: np.ndarray) -> bytes:
    h, w, _ = rgb.shape
    raw = b"".join(b"\x00" + rgb[y].tobytes() for y in range(h))
    def chunk(t, d):
        c = struct.pack(">I", len(d)) + t + d
        return c + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b"")


def track_png(world) -> bytes:
    img = np.zeros(world.free.shape + (3,), np.uint8)
    img[:] = (28, 30, 36)
    img[world.free & (world.surface == 1)] = (92, 96, 108)
    img[world.free & (world.surface == 2)] = (120, 92, 60)
    img[world.free & (world.surface == 3)] = (130, 170, 200)
    img[world.free & (world.surface == 0)] = (110, 40, 40)
    img[world.ramp_k > 0] = (200, 140, 40)
    return png_bytes(img[::-1])


def _poly(xs, ys, world, color, w=1.6):
    pts = " ".join(f"{(x - world.origin[0]) / world.res:.1f},{world.H - (y - world.origin[1]) / world.res:.1f}" for x, y in zip(xs, ys))
    return f'<polyline points="{pts}" fill="none" stroke="{color}" stroke-width="{w}"/>'


def _line_chart(series, w=420, h=130, labels=None):
    series = [s for s in series if len(s)]
    if not series:
        return "<p class=nd>no data</p>"
    allv = np.concatenate([np.asarray(s, float) for s in series])
    lo, hi = float(allv.min()), float(allv.max())
    hi = hi if hi > lo else lo + 1
    cols = ["#4aa3ff", "#ffb347", "#7bd88f", "#ff6b81", "#c792ea"]
    out = [f'<svg width="{w}" height="{h}" viewBox="0 0 {w} {h}" class=chart>']
    for k, s in enumerate(series):
        s = np.asarray(s, float)
        xs = np.linspace(4, w - 4, len(s)) if len(s) > 1 else np.array([w / 2])
        ys = h - 14 - (s - lo) / (hi - lo) * (h - 24)
        out.append(f'<polyline fill="none" stroke="{cols[k % 5]}" stroke-width="1.6" points="' + " ".join(f"{x:.1f},{y:.1f}" for x, y in zip(xs, ys)) + '"/>')
    out.append(f'<text x="6" y="11" class=ax>{hi:.2f}</text><text x="6" y="{h-3}" class=ax>{lo:.2f}</text></svg>')
    return "".join(out)


def _tbl(rows, head):
    if not rows:
        return "<p class=nd>no data</p>"
    return "<table><tr>" + "".join(f"<th>{E(str(h))}</th>" for h in head) + "</tr>" + "".join("<tr>" + "".join(f"<td>{E(str(c))}</td>" for c in r) + "</tr>" for r in rows) + "</table>"


def collect(root: str, track: str) -> dict:
    st = ResearchStore(root)
    vault = ChampionVault(st.path("vault"))
    exps, bad_e = st.all_experiments()
    rankings, bad_r = st.rankings.read_all()
    cfg = st.config()
    champ = vault.current(track)
    logs = {}
    ld = st.path("logs")
    for f in sorted(os.listdir(ld)):
        if f.startswith(f"{track}_champion_v") and f.endswith(".json"):
            try:
                logs[f] = read_checked_json(os.path.join(ld, f))
            except CorruptRecord:
                pass
    active = None
    try:
        active = read_checked_json(os.path.join(ld, "active.json"))
    except (CorruptRecord, OSError):
        pass
    if resource is not None:
        ru = resource.getrusage(resource.RUSAGE_SELF)
        rusage = {"max_rss_mb": ru.ru_maxrss / (1024.0 * 1024.0 if sys.platform == "darwin" else 1024.0),   # bytes on macOS, KiB on Linux
                  "cpu_user_s": ru.ru_utime}
    else:                                # Windows
        rusage = {"max_rss_mb": float("nan"), "cpu_user_s": time.process_time()}
    return {"store": st, "vault": vault, "experiments": exps, "bad_experiment_lines": bad_e, "rankings": rankings, "config": cfg, "champion": champ,
            "history": vault.history(track), "experimental": vault.experimental(track), "logs": logs, "active": active, "compute": st.compute_totals(),
            "kb": st.kb, "rusage": rusage, "loadavg": os.getloadavg() if hasattr(os, "getloadavg") else None}


def render(root: str, track: str = "tech") -> str:
    d = collect(root, track)
    world = tracks.get(track)
    ch, kb = d["champion"], d["kb"]
    parts = ["<!doctype html><meta charset=utf-8><title>Project Velocity - research dashboard</title><style>"
             ":root{color-scheme:light dark;--bg:#fff;--fg:#1b1d21;--mut:#6a7280;--card:#f3f5f8;--bd:#d5d9e0}"
             "@media(prefers-color-scheme:dark){:root{--bg:#14161a;--fg:#e6e8ec;--mut:#98a1b0;--card:#1d2026;--bd:#2c313a}}"
             "body{background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,sans-serif;margin:16px;max-width:1100px}"
             ".g{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:12px}.c{background:var(--card);border:1px solid var(--bd);border-radius:8px;padding:10px 12px}"
             "h1{font-size:18px}h2{font-size:13px;margin:0 0 6px;color:var(--mut);text-transform:uppercase;letter-spacing:.04em}table{border-collapse:collapse;width:100%;font-size:12px}"
             "td,th{border-bottom:1px solid var(--bd);padding:2px 6px;text-align:left}.nd{color:var(--mut);font-style:italic}.chart{background:var(--bg);border:1px solid var(--bd)}.ax{font-size:9px;fill:var(--mut)}"
             ".warn{color:#d9822b}</style>"]
    parts.append(f"<h1>Project Velocity &mdash; {E(track)}</h1><p class=nd>Generated {time.strftime('%Y-%m-%d %H:%M:%S')} from {E(d['store'].root)}. "
                 "Every value is read from the persisted store; missing data is shown as 'no data'.</p><div class=g>")
    # connection
    conn = [(c.name, "VERIFIED" if c.verified else "unverified") for c in capability_matrix()]
    parts.append("<div class=c><h2>Game connection</h2><p><b>No real game is connected.</b> The engine ran against the offline surrogate simulator "
                 f"(environment: {E(str(d['config'].get('environment', {}).get('sim_model', 'unknown')))}).</p>" + _tbl(conn, ["backend", "status"]) + "</div>")
    # champion
    if ch:
        t = np.array([x for x in ch["times"] if np.isfinite(x)])
        rows = [("version", ch["version"]), ("name", ch["name"]), ("median time", f"{np.median(t):.3f}s" if len(t) else "no data"), ("best verified run", f"{t.min():.3f}s" if len(t) else "no data"),
                ("runs / finish rate", f"{len(ch['times'])} / {len(t)/len(ch['times']):.0%}"), ("category", ch["environment"].get("category")),
                ("checkpoint splits (median)", ", ".join(f"{x:.2f}" for x in np.nanmedian(np.array(ch["splits"], float), axis=0)) if ch.get("splits") else "no data")]
        parts.append("<div class=c><h2>Champion</h2>" + _tbl(rows, ["field", "value"]) + "</div>")
    else:
        parts.append("<div class=c><h2>Champion</h2><p class=nd>no champion yet</p></div>")
    # experiment
    last = [e for e in d["experiments"] if e.get("status") in ("completed", "errored")][-1:]
    cur = d["active"]
    parts.append("<div class=c><h2>Current experiment</h2>" + (f"<p><b>running:</b> {E(cur['objective'])}</p>" if cur else "<p class=nd>nothing running (no active marker)</p>")
                 + (f"<p>last: {E(last[0]['spec']['kind'])} &rarr; {E(str(last[0]['result'].get('verdict')))} ({last[0]['status']})<br><span class=nd>{E(last[0]['spec']['objective'][:160])}</span></p>" if last else "<p class=nd>no experiments recorded</p>") + "</div>")
    # training progress
    hist = [e["result"].get("hist") for e in d["experiments"] if e.get("result", {}).get("hist")]
    parts.append("<div class=c><h2>Training progress (best fitness per generation, last experiments)</h2>" + _line_chart(hist[-4:]) + "</div>")
    # champion history
    parts.append("<div class=c><h2>Champion history (median s)</h2>" + _line_chart([[h[2] for h in d["history"]]]) + _tbl([(h[0], h[1], f"{h[2]:.3f}") for h in d["history"]], ["v", "name", "median"]) + "</div>")
    # rankings
    rk = d["rankings"][-1] if d["rankings"] else None
    parts.append("<div class=c><h2>Candidate policy ranking (latest)</h2>" + (_tbl([(r["rank"], r["name"], "yes" if r["valid"] else "NO", f"{r['median']:.3f}", f"{r['std']:.3f}", f"{r['finish_rate']:.0%}") for r in rk["ranking"]],
                 ["#", "policy", "valid", "median", "std", "finish"]) + f"<p class=nd>{len(d['rankings'])} rankings stored; actual completion time, not training reward</p>" if rk else "<p class=nd>no ranking yet</p>") + "</div>")
    # techniques / failures
    ex = kb.find(kind="exploit")
    parts.append("<div class=c><h2>Discovered techniques (environment shown)</h2>" + _tbl([(e["title"][:48], e["status"], e["environment"], ",".join(k for k, v in e["flags"].items() if v) or "-") for e in ex], ["technique", "status", "env", "flags"]) + "</div>")
    fl = kb.find(kind="failure")
    parts.append("<div class=c><h2>Failed hypotheses / experiments</h2>" + _tbl([(f["title"][:60], f["claim"][:70]) for f in fl][-8:], ["failure", "detail"]) + "</div>")
    # KB activity
    counts = {}
    for e in kb.find():
        counts[(e["kind"], e["status"])] = counts.get((e["kind"], e["status"]), 0) + 1
    parts.append("<div class=c><h2>Knowledge-base activity</h2>" + _tbl([(k, s, n) for (k, s), n in sorted(counts.items())], ["kind", "status", "entries"]) + "</div>")
    # resources
    c = d["compute"]
    res = [("experiments logged", c["experiments"]), ("rollouts (ledger)", c["rollouts"]), ("experiment wall time", f"{c['wall_s']:.1f}s"), ("experiment CPU time", f"{c['cpu_s']:.1f}s"),
           ("dashboard process max RSS", f"{d['rusage']['max_rss_mb']:.0f} MB"), ("load average (1/5/15m)", ", ".join(f"{x:.2f}" for x in d["loadavg"]) if d["loadavg"] else "n/a"),
           ("CPU cores", os.cpu_count()), ("GPU", "not used")]
    parts.append("<div class=c><h2>Resource utilisation</h2>" + _tbl(res, ["metric", "value"]) + (f"<p class=warn>{d['bad_experiment_lines']} corrupted experiment line(s) quarantined</p>" if d["bad_experiment_lines"] else "") + "</div>")
    parts.append("</div>")
    # trajectories + telemetry
    parts.append("<h2 style='margin-top:14px'>Trajectory comparison (champion versions)</h2><div class=c>")
    logs = list(d["logs"].items())[-3:]
    if logs:
        png = base64.b64encode(track_png(world)).decode()
        cols = ["#4aa3ff", "#ffb347", "#7bd88f"]
        svg = f'<svg viewBox="0 0 {world.W} {world.H}" width="520" style="max-width:100%"><image href="data:image/png;base64,{png}" width="{world.W}" height="{world.H}"/>'
        for k, (fn, lg) in enumerate(logs):
            svg += _poly(lg["x"], lg["y"], world, cols[k])
        svg += "</svg>"
        parts.append(svg + "<p>" + " ".join(f'<span style="color:{cols[k]}">&#9632;</span> v{lg["version"]} {E(lg["name"])} ({lg["time"]:.3f}s)' for k, (fn, lg) in enumerate(logs)) + "</p>")
        parts.append("<h2>Speed vs route progress (m/s)</h2>" + _line_chart([lg["speed"] for _, lg in logs], w=700, h=150))
        last_lg = logs[-1][1]
        air = float(np.mean(last_lg["air"])) if last_lg["air"] else 0.0
        parts.append(f"<p>Latest champion run telemetry: top speed {max(last_lg['speed']):.1f} m/s, mean {np.mean(last_lg['speed']):.1f} m/s, airborne {air:.1%} of the run.</p>")
    else:
        parts.append("<p class=nd>no run logs stored yet</p>")
    parts.append("</div></html>")
    return "".join(parts)


def serve(root, track="tech", port=8765):  # pragma: no cover
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    class H(BaseHTTPRequestHandler):
        def do_GET(self):
            body = render(root, track).replace("<!doctype html>", "<!doctype html><meta http-equiv=refresh content=5>").encode()
            self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8"); self.end_headers(); self.wfile.write(body)
    ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
