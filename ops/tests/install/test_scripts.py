from __future__ import annotations

import os
import subprocess
import textwrap
from pathlib import Path

import pytest

OPS = Path(__file__).resolve().parents[2]
INSTALL = OPS / "install"
FIREWALL = INSTALL / "firewall.sh"
INSTALLER = INSTALL / "install.sh"
UNINSTALLER = INSTALL / "uninstall.sh"
DISPATCHER = INSTALL / "nm-dispatcher" / "90-palmpc"
UNIT = INSTALL / "palmpcd.service"


def run(cmd, env=None):
    return subprocess.run(
        [str(part) for part in cmd],
        cwd=OPS,
        env=env,
        text=True,
        capture_output=True,
        check=False,
    )


def write_tool(path: Path, body: str) -> None:
    path.write_text(textwrap.dedent(body).lstrip())
    path.chmod(0o755)


@pytest.fixture
def fake_tools(tmp_path):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    write_tool(
        bin_dir / "firewall-cmd",
        """\
        #!/bin/sh
        case "$1" in
          --permanent)
            case "$2" in
              --get-zones) printf 'FedoraWorkstation\\n'; exit 0 ;;
              --zone=palmpc)
                case "$3" in
                  --query-port=*|--query-service=*) exit 1 ;;
                  *) exit 0 ;;
                esac ;;
              *) exit 0 ;;
            esac ;;
          --info-service=*) exit 0 ;;
          *) exit 0 ;;
        esac
        """,
    )
    write_tool(
        bin_dir / "nmcli",
        """\
        #!/bin/sh
        case "$*" in
          "-t -f NAME connection show") printf 'my-hotspot\\n' ;;
          "-g connection.zone connection show my-hotspot") printf '\\n' ;;
          *) exit 0 ;;
        esac
        """,
    )
    write_tool(bin_dir / "systemctl", "#!/bin/sh\nexit 0\n")
    write_tool(bin_dir / "id", "#!/bin/sh\nprintf '1000\\n'\n")
    env = os.environ.copy()
    env["PATH"] = str(bin_dir) + os.pathsep + env.get("PATH", "")
    return env


def test_shell_syntax():
    for path in (INSTALLER, UNINSTALLER, FIREWALL):
        result = run(["bash", "-n", path])
        assert result.returncode == 0, result.stderr
    result = run(["sh", "-n", DISPATCHER])
    assert result.returncode == 0, result.stderr


def test_unit_has_sandbox_directives():
    text = UNIT.read_text()
    for directive in (
        "ExecStart=%h/.local/bin/palmpcd --config %h/.config/palmpc/config.toml",
        "RuntimeDirectory=palmpc",
        "RuntimeDirectoryMode=0700",
        "UMask=0077",
        "NoNewPrivileges=yes",
        "CapabilityBoundingSet=",
        "ProtectSystem=strict",
        "ProtectHome=read-only",
        "RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX",
        "SystemCallFilter=@system-service",
        "LockPersonality=yes",
        "MemoryDenyWriteExecute=yes",
    ):
        assert directive in text
    assert "ReadWritePaths=-%h/.config/palmpc" not in text


def test_unit_avoids_broken_restrict_suidsgid():
    lines = [line.strip() for line in UNIT.read_text().splitlines()]
    assert "RestrictSUIDSGID=yes" not in lines
    assert "ENOSYS" in "\n".join(lines)


def test_dispatcher_has_expected_ports():
    text = DISPATCHER.read_text()
    assert "47820" in text
    assert "47822" in text
    assert "IP4_GATEWAY" in text


def test_install_plan(tmp_path, fake_tools):
    bin_dir = tmp_path / "bins"
    bin_dir.mkdir()
    for name in ("palmpcd", "palmpcctl"):
        write_tool(bin_dir / name, "#!/bin/sh\nexit 0\n")
    config = tmp_path / "missing.toml"
    root = tmp_path / "root with space"
    root.mkdir()

    result = run(
        [
            INSTALLER,
            "--bin-dir",
            bin_dir,
            "--config",
            config,
            "--writable-root",
            root,
        ],
        env=fake_tools,
    )
    assert result.returncode == 0, result.stderr
    out = result.stdout
    assert "mode:        DRY-RUN" in out
    assert "systemctl --user enable palmpcd" in out
    assert f'ReadWritePaths=-"{root}"' in out
    assert "PrivateTmp=no" in out
    assert "Done (dry-run only)." in out


def test_install_discovers_multiple_writable_roots(tmp_path, fake_tools):
    bin_dir = tmp_path / "bins"
    bin_dir.mkdir()
    for name in ("palmpcd", "palmpcctl"):
        write_tool(bin_dir / name, "#!/bin/sh\nexit 0\n")
    config = tmp_path / "config.toml"
    config.write_text(
        textwrap.dedent(
            """\
            [[roots]]
            id = "home"
            path = "/home/u"
            writable = false

            [[roots]]
            id = "shared"
            path = "/home/u/shared"
            writable = true

            [[roots]]
            id = "scratch"
            path = "/tmp/scratch"
            writable = true
            """
        )
    )
    result = run([INSTALLER, "--bin-dir", bin_dir, "--config", config], env=fake_tools)
    assert result.returncode == 0, result.stderr
    out = result.stdout
    assert 'ReadWritePaths=-"/home/u/shared"' in out
    assert 'ReadWritePaths=-"/tmp/scratch"' in out
    assert 'ReadWritePaths=-"/home/u"' not in out
    assert "PrivateTmp=no" in out


def test_install_repeatable_writable_root(tmp_path, fake_tools):
    bin_dir = tmp_path / "bins"
    bin_dir.mkdir()
    for name in ("palmpcd", "palmpcctl"):
        write_tool(bin_dir / name, "#!/bin/sh\nexit 0\n")
    missing = tmp_path / "missing.toml"
    result = run(
        [
            INSTALLER,
            "--bin-dir",
            bin_dir,
            "--config",
            missing,
            "--writable-root",
            "/srv/a",
            "--writable-root",
            "/srv/b",
        ],
        env=fake_tools,
    )
    assert result.returncode == 0, result.stderr
    out = result.stdout
    assert 'ReadWritePaths=-"/srv/a"' in out
    assert 'ReadWritePaths=-"/srv/b"' in out


def test_firewall_plan(fake_tools):
    result = run(
        [FIREWALL, "--connection", "my-hotspot", "--no-mdns"], env=fake_tools
    )
    assert result.returncode == 0, result.stderr
    out = result.stdout
    assert "--new-zone=palmpc" in out
    assert "--set-target=DROP" in out
    assert "--add-port=47820/tcp" in out
    assert "--add-port=47822/tcp" in out
    assert "--add-service=dhcp" in out
    assert "--add-service=dhcpv6-client" in out
    assert "--add-service=mdns" not in out
    assert "CONNECTION=my-hotspot" in out
    assert "nmcli connection modify my-hotspot connection.zone palmpc" in out
    assert "Done (dry-run only)." in out


def test_firewall_uninstall_plan(fake_tools):
    result = run([FIREWALL, "--uninstall"], env=fake_tools)
    assert result.returncode == 0, result.stderr
    assert "rm -f /var/lib/palmpc/firewall-state" in result.stdout


def test_firewall_apply_requires_root(fake_tools):
    result = run([FIREWALL, "--apply", "--yes"], env=fake_tools)
    assert result.returncode != 0
    assert "must run as root" in result.stderr
