"""프리셋은 작업 폴더와 무관하게 패키지에서 읽는다."""

from pathlib import Path

from .config import Config, check
from .files import strict_json

DEFAULT = "balanced-2x12"
NAMES = (DEFAULT, "strict-2x12")


def preset_path(value):
    if value in NAMES:
        return Path(__file__).resolve().parents[1] / "presets" / (value + ".json")
    return Path(value)


def load_preset(value=DEFAULT, **overrides):
    data = strict_json(preset_path(value).read_bytes())
    check(type(data) is dict and set(data) <= vars(Config()).keys(), "설정 키 오류")
    return Config(**{**data, **overrides})
