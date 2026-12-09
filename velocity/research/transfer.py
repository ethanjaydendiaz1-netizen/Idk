"""Cross-policy knowledge transfer and complete-track integration (spec 5.6, 5.8).

Nothing here assumes that combining policies helps. Every transplant/hybrid is a NEW pool entry, tested on held-out scenarios
against the recipient, recorded in the knowledge base (as evidence for or against), and the originals are never touched.
"""
from __future__ import annotations
import numpy as np
from .ranking import PolicyEntry, Competition
from .stats import compare
from ..learning.cmaes import minimize
from ..learning.evaluate import Scenarios, SectionedEvaluator


def transplant(recipient: PolicyEntry, donor: PolicyEntry, s_a: float, s_b: float, name: str) -> PolicyEntry:
    """Recipient everywhere except [s_a, s_b) where the donor's controller (line + speed profile + tail params) is used."""
    L = max(recipient.bounds[-1], donor.bounds[-1])
    b = sorted(set(recipient.bounds) | set(donor.bounds) | {float(s_a), float(s_b)})
    zs = []
    for lo, hi in zip(b[:-1], b[1:]):
        m = 0.5 * (lo + hi)
        zs.append((donor if s_a <= m < s_b else recipient).z_at(m).tolist())
    # merge identical neighbouring sections
    mz, mb = [zs[0]], [b[0]]
    for z, edge in zip(zs[1:], b[1:-1]):
        if z != mz[-1]:
            mz.append(z); mb.append(edge)
    mb.append(b[-1])
    return PolicyEntry(name, mz, mb, "transplant", [recipient.name, donor.name], f"{donor.name} on s=[{s_a:.0f},{s_b:.0f}) into {recipient.name}")


def evaluate_transfer(comp: Competition, recipient: PolicyEntry, donor: PolicyEntry, s_a, s_b, held_seed=777, S=10, store=None, add_if_not_hurting=False):
    """Independent test of ONE combination on held-out scenarios. Returns a dict; records evidence in the KB if a store is given."""
    scen = Scenarios.make(S, seed=held_seed)
    cand = transplant(recipient, donor, s_a, s_b, f"{recipient.name}<-{donor.name}[{s_a:.0f}-{s_b:.0f}]")
    t_c = comp.run_entry(cand, scen).time[0]
    t_r = comp.run_entry(recipient, scen).time[0]
    c = compare(t_c, t_r, min_n=min(8, S))
    verdict = "helps" if c.verdict == "A_faster" else ("hurts" if c.verdict == "B_faster" else "no_effect")
    out = {"candidate": cand.name, "recipient": recipient.name, "donor": donor.name, "section": (s_a, s_b), "verdict": verdict,
           "median_candidate": float(np.median(t_c)), "median_recipient": float(np.median(t_r)), "gain_s": c.median_gain, "p": c.p_value,
           "finish_candidate": float(np.isfinite(t_c).mean()), "finish_recipient": float(np.isfinite(t_r).mean()),
           "times_candidate": [float(x) for x in t_c], "times_recipient": [float(x) for x in t_r]}
    if store is not None:
        kb = store.kb
        with kb.transaction():
            eid = kb.add("policy", f"Transfer {donor.name}->{recipient.name} on s=[{s_a:.0f},{s_b:.0f})",
                         f"Using {donor.name}'s controller on this section improves {recipient.name}'s lap time.", "sim", comp.world.name,
                         {"recipient": recipient.name, "donor": donor.name, "section": [s_a, s_b]})
            kb.add_evidence(eid, f"transfer-{held_seed}-{cand.name}", verdict == "helps", f"{verdict}: gain {c.median_gain:+.3f}s (p={c.p_value:.3f})", out)
    if verdict != "hurts" and add_if_not_hurting and cand.name not in comp.pool.entries:
        comp.pool.add(cand)
    return out


def transfer_matrix(comp: Competition, names=None, **kw):
    names = names or comp.pool.names()
    rows = []
    for j in range(len(comp.edges) - 1):
        a, b = comp.edges[j], comp.edges[j + 1]
        for rn in names:
            for dn in names:
                if rn != dn:
                    rows.append(evaluate_transfer(comp, comp.pool[rn], comp.pool[dn], a, b, **kw))
    return rows


# --------------------------------------------------------------------------- complete-track integration
def _owned_knots(space, route, edges, k):
    kx = route.s[np.minimum(np.linspace(0, route.M - 1, space.K).astype(int), route.M - 1)]
    return (kx >= edges[k]) & (kx < edges[k + 1] + (1e-9 if k == len(edges) - 2 else 0))


def optimize_composite(comp: Competition, entry: PolicyEntry, free: np.ndarray, scen, generations=10, popsize=10, seed=0, sigma0=0.12):
    """CMA-ES over only the `free` (nsec, D) parameters of a sectioned policy, scored on full-lap time (so dependencies are included)."""
    Zs0 = np.array(entry.zs)
    ev = SectionedEvaluator(comp.world, comp.route, comp.vp, comp.space, scen)

    def fn(X):
        Z = np.tile(Zs0[None], (len(X), 1, 1))
        Z[:, free] = X
        return ev.detailed_sections(Z, entry.bounds).fitness(0.15, 0.4)
    x, f, hist = minimize(fn, Zs0[free], sigma0, popsize, generations, seed)
    Z = Zs0.copy(); Z[free] = x
    return Z, f, hist


def integrate_strategy(comp: Competition, names=None, generations=10, popsize=10, seed=0, margin=60.0, held_seed=888, S_held=12, train_seed=31):
    """1) predict the lap as the sum of the best section times; 2) actually drive the stitched policy; the gap is the measured cost of
    ignoring cross-section dependencies; 3) repair boundaries with full-lap optimisation; 4) polish the whole trajectory;
    5) judge everything on held-out scenarios against the best single policy. Nothing is added to the pool unless it is verified better."""
    names = names or comp.pool.names()
    comp.evaluate(names)
    edges = comp.edges
    nsec = len(edges) - 1
    secs = np.array([comp.reports[n].section_times for n in names])           # (P, nsec)
    best_idx = np.argmin(secs, axis=0)
    predicted = float(sum(secs[best_idx[j], j] for j in range(nsec)))
    zs = [comp.pool[names[best_idx[j]]].z_at(0.5 * (edges[j] + edges[j + 1])).tolist() for j in range(nsec)]
    stitched = PolicyEntry("stitched", zs, list(edges), "hybrid", [names[i] for i in best_idx], "fastest section from each policy, naively stitched")
    held = Scenarios.make(S_held, seed=held_seed)
    t_best_single = {n: np.array(comp.run_entry(comp.pool[n], held).time[0]) for n in names}
    best_single = min(names, key=lambda n: np.median(t_best_single[n]))
    t_st = comp.run_entry(stitched, held).time[0]
    train = Scenarios.make(3, seed=train_seed)

    D = comp.space.D
    kx_owner = [_owned_knots(comp.space, comp.route, edges, k) for k in range(nsec)]
    rep_mask = np.zeros((nsec, D), bool)
    kpos = comp.route.s[np.minimum(np.linspace(0, comp.route.M - 1, comp.space.K).astype(int), comp.route.M - 1)]
    for k in range(nsec):
        near = np.zeros(comp.space.K, bool)
        if k > 0:
            near |= np.abs(kpos - edges[k]) <= margin
        if k < nsec - 1:
            near |= np.abs(kpos - edges[k + 1]) <= margin
        rep_mask[k, :comp.space.K] = near & kx_owner[k]
        rep_mask[k, comp.space.K:] = True
    pol_mask = np.zeros((nsec, D), bool)
    for k in range(nsec):
        pol_mask[k, :comp.space.K] = kx_owner[k]
        pol_mask[k, comp.space.K:] = True
    Zr, fr, _ = optimize_composite(comp, stitched, rep_mask, train, generations, popsize, seed)
    repaired = PolicyEntry("stitched+boundary_repair", Zr.tolist(), list(edges), "hybrid", stitched.parents, "full-lap re-optimisation of knots near section boundaries")
    Zp, fp, _ = optimize_composite(comp, repaired, pol_mask, train, generations, popsize, seed + 1)
    polished = PolicyEntry("stitched+repair+polish", Zp.tolist(), list(edges), "hybrid", stitched.parents, "full-trajectory polish")
    results = {}
    for e in (stitched, repaired, polished):
        results[e.name] = np.array(comp.run_entry(e, held).time[0])
    rows = []
    for n, t in list(t_best_single.items()) + list(results.items()):
        c = compare(t, t_best_single[best_single], min_n=8)
        rows.append({"name": n, "median": float(np.median(t)) if np.isfinite(t).any() else float("inf"), "finish": float(np.isfinite(t).mean()),
                     "vs_best_single": c.verdict, "gain_vs_best_single_s": c.median_gain})
    verified = [n for n, t in results.items() if compare(t, t_best_single[best_single], min_n=8).verdict == "A_faster"]
    return {"sections": edges, "best_per_section": [names[i] for i in best_idx], "predicted_sum_of_best_sections": predicted,
            "actual_stitched_median": float(np.median(t_st)), "dependency_cost_s": float(np.median(t_st) - predicted),
            "best_single": best_single, "rows": rows, "verified_better": verified,
            "entries": {"stitched": stitched, "stitched+boundary_repair": repaired, "stitched+repair+polish": polished}}


def dependency_matrix(comp: Competition, entry: PolicyEntry, n_perturb=14, magnitude=0.12, S=3, seed=0):
    """Measured coupling: perturb ONLY the line knots owned by section i and see how much the time spent in section j changes.
    M[i, j] is the std (s) of section-j time across perturbations. Non-zero M[i, j>i] proves downstream dependency."""
    e = entry.expanded(comp.edges)
    rng = np.random.default_rng(seed)
    nsec = e.nsec
    ev = SectionedEvaluator(comp.world, comp.route, comp.vp, comp.space, Scenarios.make(S, seed=5), airtime_weight=0.15)
    M = np.zeros((nsec, nsec)); fin_rate = np.zeros(nsec)
    base = np.array(e.zs)
    for i in range(nsec):
        own = _owned_knots(comp.space, comp.route, comp.edges, i)
        Z = np.tile(base[None], (n_perturb, 1, 1))
        noise = rng.normal(0, magnitude, (n_perturb, comp.space.K)) * own[None]
        Z[:, i, :comp.space.K] = np.clip(Z[:, i, :comp.space.K] + noise, 0, 1)
        res = ev.detailed_sections(Z, e.bounds, split_s=comp.edges[1:-1])
        vs, t = res.vsplits, res.time
        bnd = np.concatenate([np.zeros(vs.shape[:2] + (1,)), vs, t[..., None]], -1)
        sec = np.diff(bnd, axis=-1)                                           # (n, S, nsec)
        ok = np.isfinite(sec).all(-1)
        fin_rate[i] = ok.mean()
        sm = np.where(ok[..., None], sec, np.nan).mean(1)                    # mean over scenarios -> (n, nsec)
        M[i] = np.nanstd(sm, axis=0)
    downstream = [float(M[i, i + 1:].sum() / max(M[i, i], 1e-9)) if i < nsec - 1 else 0.0 for i in range(nsec)]
    return {"edges": comp.edges, "coupling_std_s": M.tolist(), "finish_rate": fin_rate.tolist(), "downstream_ratio": downstream}
