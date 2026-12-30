import json
import os
import socket

import pytest

for name in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ[name] = "1"

from povsync.batch import assess, bundle, layout, plan
from povsync.config import Config
from povsync.files import Source


@pytest.fixture(autouse=True)
def deny_external(monkeypatch):
    original = socket.socket.connect

    def connect(s, addr):
        if isinstance(addr, tuple) and addr[0] not in ("127.0.0.1", "::1"):
            raise AssertionError("no external traffic")
        return original(s, addr)

    monkeypatch.setattr(socket.socket, "connect", connect)

    def reject(*a, **kw):
        raise AssertionError("unexpected remote fetch")

    monkeypatch.setattr("povsync.media.fetch", reject)


def event(n=2):
    return {
        "eventId": "e",
        "title": "test // /* fake */",
        "start": "2026-01-01T00:00:00+09:00",
        "end": "2026-01-01T01:00:00+09:00",
        "views": [
            {
                "member": f"m{i}",
                "videoId": str(1000 + i),
                "anchor": 0,
                "duration": 3200,
                "published": True,
                "status": "estimated",
            }
            for i in range(n)
        ],
        "scenes": [{"title": "zero", "delta": 0}, {"title": "a", "delta": 123}],
    }


def source(e):
    return Source(("export default " + json.dumps([e]) + ";").encode())


def metric(lag):
    return {"lag": lag, "psr": 4.0, "snr": 30.0, "margin": 0.75, "ncc": 0.7, "support": 4}


def fixture(e, lags, cfg=None, failures=None):
    cfg = cfg or Config()
    src = source(e)
    nodes, groups, _ = layout(e)
    pairs = []
    failures = failures or {}
    for (i, j, times), lag in zip(plan(nodes, groups, cfg), lags, strict=True):
        if i in failures or j in failures:
            continue

        def obs(val):
            return {"wave": metric(val)} if val is not None else {"error": "low_energy"}

        values = lag if isinstance(lag, list) else [lag] * len(times)
        pairs.append(
            {
                "left": i,
                "right": j,
                "windows": [
                    {"start": t, "observation": obs(v)} for t, v in zip(times, values, strict=True)
                ],
            }
        )
    record = assess(e, failures, pairs, cfg)
    r, p = bundle(src, cfg, [record], "local")
    return src, r, p
