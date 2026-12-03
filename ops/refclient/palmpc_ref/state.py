from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass
from pathlib import Path

from .identity import write_atomic


@dataclass
class KnownAgent:
    agent_id: str
    fp: str
    name: str
    host: str
    port: int


class State:
    def __init__(self, state_dir: Path):
        self.state_dir = state_dir
        self.agents: dict[str, KnownAgent] = {}
        self.load()

    @property
    def path(self) -> Path:
        return self.state_dir / "known_agents.json"

    def load(self) -> None:
        if not self.path.exists():
            return
        raw = json.loads(self.path.read_text())
        for item in raw.get("agents", []):
            agent = KnownAgent(**item)
            self.agents[agent.agent_id] = agent

    def save(self) -> None:
        self.state_dir.mkdir(parents=True, exist_ok=True)
        os.chmod(self.state_dir, 0o700)
        payload = {"agents": [asdict(agent) for agent in self.agents.values()]}
        write_atomic(self.path, json.dumps(payload, indent=2).encode() + b"\n", 0o600)

    def add(self, agent: KnownAgent) -> None:
        self.agents[agent.agent_id] = agent
        self.save()

    def select(self, agent_id: str | None = None) -> KnownAgent:
        if agent_id:
            if agent_id not in self.agents:
                raise KeyError(f"unknown agent_id {agent_id}")
            return self.agents[agent_id]
        if len(self.agents) == 1:
            return next(iter(self.agents.values()))
        if not self.agents:
            raise KeyError("no paired agent; run pair first")
        raise KeyError("multiple agents paired; pass --agent-id")
