"""이벤트별 호출 기록과 마지막 측정값을 한 트랜잭션으로 저장한다."""

import hashlib
import json
import sqlite3
from contextlib import closing, contextmanager

from .config import check
from .files import same, strict_json

FILE = "checkpoint.sqlite3"


def digest(name, data):
    return hashlib.sha256((name + "\0" + data).encode()).hexdigest()


def put(db, name, item):
    data = json.dumps(item, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    with db:
        db.execute("INSERT OR REPLACE INTO events VALUES(?,?,?)", (name, data, digest(name, data)))


@contextmanager
def checkpoint(path, policy):
    new = not path.exists()
    check(not path.is_symlink(), "체크포인트 경로 오류")
    with closing(sqlite3.connect(path, timeout=0)) as db:
        db.execute("PRAGMA synchronous=FULL")
        if new:
            path.chmod(0o600)
            with db:
                db.execute("BEGIN IMMEDIATE")
                db.execute("CREATE TABLE events (id TEXT PRIMARY KEY, data TEXT, checksum TEXT)")
                db.execute("CREATE TABLE policy (data TEXT)")
                db.execute("INSERT INTO policy VALUES(?)", (json.dumps(policy),))
                for name in policy["ids"]:
                    initial = json.dumps({"round": 0, "history": [], "evidence": None})
                    db.execute(
                        "INSERT INTO events VALUES(?,?,?)", (name, initial, digest(name, initial))
                    )
        (stored,) = db.execute("SELECT data FROM policy").fetchall()
        check(same(strict_json(stored[0]), policy), "원본·범위·설정·모드 불일치")
        state = {}
        for name, data, checksum in db.execute("SELECT id, data, checksum FROM events"):
            check(checksum == digest(name, data), "체크포인트 손상")
            state[name] = strict_json(data)
        check(set(policy["ids"]) == set(state), "체크포인트 누락")
        yield db, state
