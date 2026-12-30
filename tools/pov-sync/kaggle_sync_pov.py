"""노트북에서는 검토용 파일만 만든다."""

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path


def bootstrap():
    if not shutil.which("ffmpeg"):
        subprocess.run(["apt-get", "update", "-qq"], check=True)
        subprocess.run(["apt-get", "install", "-y", "-qq", "ffmpeg"], check=True)
    subprocess.run(
        [
            sys.executable,
            "-m",
            "pip",
            "install",
            "--disable-pip-version-check",
            "-q",
            "-r",
            str(Path(__file__).with_name("requirements.txt")),
        ],
        check=True,
    )


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--events", required=True, type=Path)
    p.add_argument("--limit", type=int, default=1)
    p.add_argument("--offset", type=int, default=0)
    p.add_argument("--only-event")
    p.add_argument("--config", type=Path)
    p.add_argument("--audio-dir", type=Path)
    p.add_argument("--install", action="store_true")
    p.add_argument("--cache-dir", type=Path, default=Path("/kaggle/temp/pov-cache"))
    p.add_argument("--output-dir", type=Path, default=Path("/kaggle/working/outputs"))
    a = p.parse_args()
    if a.install:
        bootstrap()
    for k in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
        os.environ[k] = "1"
    from povsync.cli import entry

    args = [
        "--events",
        str(a.events),
        "--limit",
        str(a.limit),
        "--offset",
        str(a.offset),
        "--dry-run",
        "--cache-dir",
        str(a.cache_dir),
        "--out",
        str(a.output_dir / "pov-sync-result.json"),
        "--patch",
        str(a.output_dir / "pov-events.patch.json"),
    ]
    for name in ("only_event", "config", "audio_dir"):
        val = getattr(a, name)
        if val:
            args += ["--" + name.replace("_", "-"), str(val)]
    return entry("sync", args)


if __name__ == "__main__":
    raise SystemExit(main())
