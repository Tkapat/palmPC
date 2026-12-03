from __future__ import annotations

from fake_agent import denied, root_denied


def test_deny_matches_any_depth() -> None:
    assert denied([".pki", "key"])
    assert denied(["a", ".ssh", "id"])
    assert denied(["x", ".config", "google-chrome", "Default"])
    assert denied(["x", ".config", "chromium"])
    assert denied([".mozilla", "profile"])


def test_deny_is_component_exact() -> None:
    assert not denied([".sshfoo"])
    assert not denied([".config"])
    assert not denied(["notssh"])


def test_root_inside_denied_directory_is_refused(tmp_path) -> None:
    (tmp_path / ".ssh").mkdir()
    (tmp_path / "home").mkdir()
    assert root_denied(tmp_path / ".ssh")
    assert not root_denied(tmp_path / "home")
