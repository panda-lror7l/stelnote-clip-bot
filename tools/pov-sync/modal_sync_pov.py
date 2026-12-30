"""공개 VOD 배치. Python 직접 실행은 비용 계산이 기본이다."""

import argparse
import sys
from contextlib import ExitStack
from importlib.util import find_spec
from pathlib import Path

from povsync.cli import select
from povsync.config import CheckError, check, safe_error
from povsync.cost import BudgetStop, ceiling, preflight
from povsync.files import Source
from povsync.presets import DEFAULT, load_preset, preset_path
from povsync.runner import run, task

EVENTS = Path(__file__).resolve().parents[2] / "src/data/pov-events.js"


def main(argv=None, remote=None):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--events", type=Path, default=EVENTS)
    p.add_argument("--output-dir", type=Path, default=Path("outputs"))
    policy = p.add_mutually_exclusive_group()
    policy.add_argument(
        "--preset", default=DEFAULT, help="balanced-2x12, strict-2x12 또는 JSON 경로"
    )
    policy.add_argument("--config", type=Path)
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--plan", "--dry-run", action="store_true")
    mode.add_argument("--execute", action="store_true", help="원격 측정 허용")
    p.add_argument("--offset", type=int, default=0)
    p.add_argument("--limit", type=int)
    p.add_argument("--only-event")
    p.add_argument("--max-estimated-usd", default="1")
    p.add_argument("--month-used-usd", default="0", help="이 체크포인트를 제외한 월 사용액")
    p.add_argument("--max-retries", type=int, default=2)
    p.add_argument(
        "--retry-failed", nargs="?", const=1, type=int, default=0, help="수동 재시도 회차"
    )
    p.add_argument("--batch-size", type=int, default=10, help="요약 표 묶음 크기")
    a = p.parse_args(argv)
    src = Source(a.events.read_bytes())
    cfg = load_preset(a.config or a.preset)
    rows = select(src, a.limit, a.only_event, a.offset)
    check(0 <= a.max_retries <= 5 and a.retry_failed >= 0 and a.batch_size > 0, "실행 옵션 오류")
    print(
        f"선택 {len(rows)}건 · 영상 {sum(len(e.get('views', [])) for e in rows)}개 · "
        f"{cfg.window}초 × {cfg.windows}창 · 임계값 {cfg.threshold}"
    )
    if not a.execute:
        preflight(
            [task(e, cfg) for e in rows], cfg, 0, ceiling(a.max_estimated_usd, a.month_used_usd)
        )
        print("신규 실행 기준. 원격 호출과 파일 쓰기 없음")
        return 0
    with ExitStack() as stack:

        def connect():
            try:
                from povsync.worker import app, run_event

                stack.enter_context(app.run())
                return run_event.remote
            except Exception:
                raise CheckError("Modal 초기화 실패. SDK와 호출 측 환경변수를 확인하세요") from None

        run(
            src,
            rows,
            cfg,
            a.output_dir,
            remote,
            connect=connect,
            max_usd=a.max_estimated_usd,
            other_usd=a.month_used_usd,
            retries=a.max_retries,
            retry_round=a.retry_failed,
            batch_size=a.batch_size,
            inputs=(a.events, preset_path(a.config or a.preset)),
        )
    return 0


def entry(argv=None, remote=None):
    try:
        return main(argv, remote)
    except BudgetStop as exc:
        print("비용 중단", str(exc), file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        print("중단됨. 같은 폴더에서 재개하세요.", file=sys.stderr)
        return 130
    except Exception as exc:
        print("실행 중단", safe_error(exc), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(entry())

elif find_spec("modal") is not None:
    from povsync.worker import app, run_event

    @app.local_entrypoint()
    def batch(*args):
        code = entry(list(args), run_event.remote)
        if code:
            raise SystemExit(code)
