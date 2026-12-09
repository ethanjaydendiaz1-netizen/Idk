import os, subprocess, sys

from velocity import editions


def _parse(argv, monkeypatch=None):
    """Run cli.main's parser without executing the command."""
    import velocity.cli as cli
    captured = {}
    orig = cli.argparse.ArgumentParser.parse_args

    def grab(self, args=None, namespace=None):
        ns = orig(self, args, namespace)
        captured["a"] = ns
        ns.f = lambda a: None
        return ns
    cli.argparse.ArgumentParser.parse_args = grab
    try:
        cli.main(argv)
    finally:
        cli.argparse.ArgumentParser.parse_args = orig
    return captured["a"]


def test_classic_cli_unchanged(monkeypatch):
    monkeypatch.delenv("VELOCITY_EDITION", raising=False)
    a = _parse(["learn2"])
    assert a.mode == "digital" and a.sim_dt is None and a.hold is None and not a.recover
    r = _parse(["real-run", "p.json"])
    assert r.game == "tmnf" and r.period == 20 and r.port == 8478


def test_tm2020_edition_defaults(monkeypatch):
    monkeypatch.delenv("VELOCITY_EDITION", raising=False)
    a = _parse(["--edition", "tm2020", "learn2"])
    assert a.mode == "analog" and abs(a.sim_dt * a.hold - 0.05) < 1e-12 and a.delay_p == 0.8 and a.recover and a.exact_rotation
    r = _parse(["--edition", "tm2020", "real-run", "p.json"])
    assert r.game == "tm2020" and r.period == 50 and r.port == 9000
    a2 = _parse(["--edition", "tm2020", "learn2", "--mode", "digital"])      # explicit flags still win
    assert a2.mode == "digital"


def test_env_selects_edition(monkeypatch):
    monkeypatch.setenv("VELOCITY_EDITION", "tmnf")
    r = _parse(["real-run", "p.json"])
    assert r.game == "tmnf" and r.edition == "tmnf"


def test_export_makes_a_standalone_copy(tmp_path):
    dest = editions.export("tm2020", str(tmp_path / "tm2020"))
    assert open(os.path.join(dest, "velocity", "EDITION")).read().strip() == "tm2020"
    assert os.path.exists(os.path.join(dest, "pyproject.toml")) and os.path.exists(os.path.join(dest, "EDITION.json"))
    out = subprocess.run([sys.executable, "-m", "velocity", "editions"], cwd=dest, capture_output=True, text=True,
                         env={k: v for k, v in os.environ.items() if k != "VELOCITY_EDITION"})
    assert out.returncode == 0 and "* tm2020" in out.stdout
