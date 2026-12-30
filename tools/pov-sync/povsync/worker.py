"""공개 영상의 지정 구간만 읽고 측정값을 반환한다."""

import tempfile

import modal

from .cost import TIMEOUT

app = modal.App("stelnote-pov-audio-batch")
image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg")
    .pip_install("numpy>=1.26,<3", "scipy>=1.12,<2", "json5>=0.10,<1")
    .env({"OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1", "MKL_NUM_THREADS": "1"})
    .add_local_python_source("povsync")
)


@app.function(
    image=image,
    cpu=(1.0, 1.0),
    memory=(2048, 2048),
    max_containers=1,
    retries=0,
    scaledown_window=5,
    timeout=TIMEOUT,
)
def run_event(nodes: dict, jobs: list, settings: dict):
    from povsync.batch import measure_jobs
    from povsync.config import Config
    from povsync.media import Audio

    cfg = Config(**settings)
    with tempfile.TemporaryDirectory() as cache:
        return measure_jobs(nodes, jobs, Audio(cache, cfg), cfg)
