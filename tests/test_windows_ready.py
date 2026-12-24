"""Windows readiness: nothing imports Unix-only modules unguarded, text files are written as UTF-8, doctor runs, the
Windows scripts exist with CRLF line endings."""
import builtins, importlib, os, pathlib, re, sys
import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]


def test_dashboard_imports_without_the_unix_resource_module(monkeypatch):
    real_import = builtins.__import__
    def fake(name, *a, **k):
        if name == "resource":
            raise ImportError("no resource on Windows")
        return real_import(name, *a, **k)
    monkeypatch.setattr(builtins, "__import__", fake)
    sys.modules.pop("velocity.dashboard", None)
    d = importlib.import_module("velocity.dashboard")
    assert d.resource is None
    sys.modules.pop("velocity.dashboard", None)


def test_text_writes_name_an_encoding():
    bad = []
    for p in (ROOT / "velocity").rglob("*.py"):
        for i, line in enumerate(p.read_text(encoding="utf-8").splitlines(), 1):
            if re.search(r'open\([^)]*"[wax]"\)', line):
                bad.append(f"{p.relative_to(ROOT)}:{i}")
    assert not bad, bad


def test_doctor_runs_and_reports_ready():
    from velocity import doctor
    rows = doctor.checks(probe_ports=False)
    assert not [r for r in rows if r[0] == doctor.FAIL], rows
    assert "Ready for training." in doctor.report(rows)


@pytest.mark.parametrize("name", ["scripts/setup_windows.bat", "velocity.bat"])
def test_windows_scripts_have_crlf(name):
    data = (ROOT / name).read_bytes()
    assert b"\r\n" in data and data.count(b"\n") == data.count(b"\r\n")
