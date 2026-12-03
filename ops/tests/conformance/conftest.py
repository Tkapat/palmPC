from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "refclient"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from fake_agent import FakeAgent, start_fake_agent
from palmpc_ref.client import PalmpcClient


@dataclass
class AgentHandle:
    host: str
    port: int
    fp: str
    cert_path: Path | None
    key_path: Path | None
    root_id: str
    root: Path | None
    fake: FakeAgent | None = None


@pytest.fixture(scope="session")
def agent(tmp_path_factory):
    base_url = os.environ.get("PALMPC_BASE_URL")
    if base_url:
        parsed = urlsplit(base_url)
        fp = os.environ.get("PALMPC_FP")
        if not fp:
            pytest.fail("PALMPC_BASE_URL requires PALMPC_FP")
        cert = os.environ.get("PALMPC_CERT")
        key = os.environ.get("PALMPC_KEY")
        root_dir = os.environ.get("PALMPC_ROOT_DIR")
        yield AgentHandle(
            host=parsed.hostname or "127.0.0.1",
            port=parsed.port or 47820,
            fp=fp,
            cert_path=Path(cert) if cert else None,
            key_path=Path(key) if key else None,
            root_id=os.environ.get("PALMPC_ROOT_ID", "home"),
            root=Path(root_dir) if root_dir else None,
        )
        return

    fake = start_fake_agent(tmp_path_factory.mktemp("palmpc-conformance"))
    try:
        yield AgentHandle(
            host=fake.host,
            port=fake.port,
            fp=fake.fp,
            cert_path=fake.cert_path,
            key_path=fake.key_path,
            root_id=fake.root_id,
            root=fake.root,
            fake=fake,
        )
    finally:
        fake.close()


@pytest.fixture(scope="session")
def client(agent):
    return PalmpcClient(
        agent.host,
        agent.port,
        agent.fp,
        agent.cert_path,
        agent.key_path,
    )


@pytest.fixture(scope="session")
def openapi():
    import yaml

    path = Path(__file__).resolve().parents[3] / "protocol" / "openapi.yaml"
    return yaml.safe_load(path.read_text())
