"""외부 요청 없이 잡음 영상 두 개와 시험용 목록을 만든다."""

import argparse
import json
import wave
from pathlib import Path

import numpy as np


def make(directory):
    out = Path(directory)
    out.mkdir(parents=True, exist_ok=False)
    rate = 8000
    seconds = 480
    rng = np.random.default_rng(42)
    x = rng.normal(0, 0.075, seconds * rate).astype("f")
    y = rng.normal(0, 0.05, len(x)).astype("f")
    y[41 * rate :] += x[: -41 * rate]
    views = []
    for i, signal in enumerate([x, y]):
        no = str(900000000000 + i)
        with wave.open(str(out / (no + ".wav")), "wb") as f:
            f.setparams((1, 2, rate, 0, "NONE", "not compressed"))
            f.writeframes((np.clip(signal, -1, 1) * 32767).astype("<i2").tobytes())
        views.append(
            {
                "member": ["tabi", "lize"][i],
                "videoId": no,
                "duration": seconds,
                "anchor": 4 * i,
                "status": "estimated",
                "published": True,
            }
        )
    e = {
        "eventId": "offline-demo",
        "title": "로컬 잡음 시험",
        "start": "2026-01-01T00:00:00+09:00",
        "end": "2026-01-01T00:08:00+09:00",
        "views": views,
        "scenes": [{"title": "테스트", "delta": 10}],
    }
    (out / "events.js").write_text(
        "// 합성 잡음 시험\nexport default " + json.dumps([e], ensure_ascii=False) + ";\n",
        encoding="utf-8",
    )
    (out / "config.json").write_text('{"window":60,"radius":45}\n', encoding="utf-8")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("directory")
    make(p.parse_args().directory)
