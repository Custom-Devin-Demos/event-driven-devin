from dataclasses import dataclass, field
from pathlib import Path

import yaml

REPO_ROOT = Path(__file__).resolve().parent.parent


@dataclass
class Rollout:
    rollout: str
    name: str
    source_system: str
    source_adapter: str
    source_dir: Path
    encoding: str
    field_map_path: Path
    stores: list
    checks: object = "all"
    field_map: dict = field(default_factory=dict)

    @property
    def target_system(self):
        return self.field_map.get("target_system", "Target POS")


def load_rollout(path) -> Rollout:
    path = Path(path)
    raw = yaml.safe_load(path.read_text())
    base = REPO_ROOT
    rollout = Rollout(
        rollout=raw["rollout"],
        name=raw["name"],
        source_system=raw["source_system"],
        source_adapter=raw["source_adapter"],
        source_dir=base / raw["source_dir"],
        encoding=raw.get("encoding", "utf-8"),
        field_map_path=base / raw["field_map"],
        stores=[str(s) for s in raw["stores"]],
        checks=raw.get("checks", "all"),
    )
    rollout.field_map = yaml.safe_load(rollout.field_map_path.read_text())
    return rollout
