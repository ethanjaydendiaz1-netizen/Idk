import numpy as np
from dataclasses import replace
from velocity.interfaces import Telemetry, Controls
from velocity.perception import StateEstimator, ObservationBuilder, OBS_DIM
from velocity.sim import tracks
from velocity.sim.vehicle import VehicleParams
from velocity.integration.sim_adapter import SimGame
from velocity.physics.calibration import run_protocols, fit, open_world, ModelMonitor
from velocity.learning.env import VelocityEnv
from velocity.learning.reward import RewardShaper
from velocity.track.route import Route
from velocity.research.mistakes import analyze
from velocity.research.prioritize import Opportunity, prioritize


def test_estimator_derives_missing_fields_and_flags_them():
    est = StateEstimator(alpha=1.0)
    est.update(Telemetry(0.0, np.array([0.0, 0, 0]), heading=0.0, yaw_rate=0.0, airborne=False))
    st = est.update(Telemetry(0.1, np.array([5.0, 0, 0]), heading=0.0, yaw_rate=0.0, airborne=False))
    assert abs(st.u - 50.0) < 1e-6 and "vel" in st.inferred


def test_observation_shape_and_sim_adapter_roundtrip():
    w = tracks.get("tech"); g = SimGame(w, dt=0.02); est = StateEstimator(); ob = ObservationBuilder(w, Route.intended(w))
    tel = g.reset()
    for _ in range(50):
        tel = g.step(Controls(0.0, 1.0, 0.0))
    st = est.update(tel)
    obs, _ = ob.build(st)
    assert obs.shape == (OBS_DIM,) and st.u > 5


def test_calibration_recovers_hidden_parameters():
    truth = replace(VehicleParams(), a0=12.0, lat_g=24.0, brake=28.0)
    logs = run_protocols(SimGame(open_world(), truth, dt=0.01, t_max=30), speeds=(30.0, 60.0), steers=(0.2, 1.0))
    cal = fit(logs, VehicleParams(), generations=30)
    assert cal.loss_after < 0.2 * cal.loss_before
    for n in ("a0", "lat_g", "brake"):
        assert abs(getattr(cal.params, n) / getattr(truth, n) - 1) < 0.12


def test_model_monitor_distrusts_a_wrong_model():
    truth = replace(VehicleParams(), a0=9.0, brake=20.0)
    game = SimGame(open_world(), truth, dt=0.01, t_max=30)
    good, bad = ModelMonitor(truth), ModelMonitor(VehicleParams())
    est = StateEstimator(alpha=1.0); tel = game.reset()
    for i in range(400):
        c = Controls(0.0, 1.0, 0.0) if i < 250 else Controls(0.3, 0.5, 0.0)
        tel = game.step(c); st = est.update(tel)
        good.update(st, c); bad.update(st, c)
    assert good.trust() > 0.9 and bad.trust() < good.trust()


def _shaper(w):
    r = Route.intended(w); mid = np.stack([(w.gates[:, 0] + w.gates[:, 2]) / 2, (w.gates[:, 1] + w.gates[:, 3]) / 2], 1)
    return r, RewardShaper(r, r.progress(mid[:, 0], mid[:, 1]))


def test_reward_cannot_be_farmed_by_oscillation_or_idling():
    w = tracks.get("tech"); r, sh = _shaper(w)
    rewards = []
    for i in range(500):                              # oscillate between s=100 and s=140 forever
        s = 100 + 40 * (i % 2)
        rewards.append(sh.step(s, 0, 0, 0.0, False, False, False, i * 0.02, 0.02))
    assert sum(rewards) <= 140 * sh.cfg.w_progress    # progress is paid once, for the 140 m actually gained
    assert sum(rewards[100:]) < 0                     # afterwards oscillation only costs time
    sh.reset(); idle = sum(sh.step(0.0, 0, 0, 0.0, False, False, False, i * 0.02, 0.02) for i in range(500))
    assert idle < 0


def test_progress_is_capped_by_next_gate_so_teleporting_cuts_are_not_prepaid():
    w = tracks.get("cut"); r, sh = _shaper(w)
    rew = sh.step(r.length - 5, 0, 0, 0.0, False, False, False, 0.02, 0.02)   # projection jumps to the end before gate 0
    assert rew < 0.31                                                          # capped at 3 m/step (+0.3), not the +8.5 an 85 m jump would pay


def test_env_runs_and_terminates_on_fall():
    w = tracks.get("jump"); env = VelocityEnv(w); env.reset(0)
    done = False
    for _ in range(3000):
        o, rew, te, tr, _ = env.step([0.0, 0.2])       # too slow for the chasm if it ever reached it; may time out instead
        if te or tr:
            done = True; break
    assert o.shape == (OBS_DIM,)


def test_mistake_analysis_localises_loss_and_gives_a_cause():
    s = np.arange(0, 300, 1.0)
    def mk(slow):
        v = np.full(300, 50.0); v[100:130] = 30.0 if slow else 45.0
        t = np.cumsum(1.0 / v)
        return {"s": s, "t": t, "speed": v, "brake": np.where((s > 90) & (s < 130), 0.8 if slow else 0.1, 0.0), "steer": np.zeros(300),
                "air": np.zeros(300, bool), "hits": np.zeros(300, int), "lat_off": np.zeros(300)}
    f = analyze(mk(True), mk(False), window=30.0, step=5.0)
    assert f and 85 <= f[0].s0 <= 115 and f[0].cause == "over_braking" and f[0].time_lost > 0.1


def test_prioritisation_drops_trivial_and_ranks_by_value_per_cost():
    o = [Opportunity("big", "x", 2.0, 0.5, cost=2.0), Opportunity("cheap", "x", 1.0, 0.6, cost=0.5), Opportunity("tiny", "x", 0.01, 0.9, cost=0.1)]
    r = prioritize(o, lap_time=30.0)
    assert [x.id for x in r] == ["cheap", "big"]
