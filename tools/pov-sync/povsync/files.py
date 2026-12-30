"""데이터 리터럴만 읽고 수정할 값의 원문 위치를 보관한다."""

import codecs
import hashlib
import json
import os
import re
import tempfile
from contextlib import contextmanager
from pathlib import Path

import json5

from .config import CheckError, check

_TRIVIA = re.compile(r"(?:\s+|//[^\r\n]*|/\*.*?\*/)*", re.DOTALL)
_KEY = re.compile(r"[$_\w]+", re.UNICODE)


def strict_json(data):
    def pairs(seq):
        out = dict(seq)
        check(len(out) == len(seq), "duplicate JSON key")
        return out

    def bad(_):
        raise ValueError("non-finite number")

    obj = json.loads(data, object_pairs_hook=pairs, parse_constant=bad)
    json.dumps(obj, allow_nan=False)
    return obj


def same(a, b):
    def canon(x):
        return json.dumps(x, sort_keys=True, allow_nan=False, separators=(",", ":"))

    return canon(a) == canon(b)


def atomic(path, data, mode=0o600):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            os.fchmod(f.fileno(), mode)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
        if hasattr(os, "O_DIRECTORY"):
            folder = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(folder)
            finally:
                os.close(folder)
    finally:
        Path(tmp).unlink(missing_ok=True)


def write_json(path, obj):
    atomic(path, (json.dumps(obj, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode())


def disjoint(*paths):
    names = [Path(x).resolve() for x in paths]
    check(len(set(names)) == len(names), "input/output path collision")


class Source:
    def __init__(self, raw):
        self.raw = raw
        self.sha = hashlib.sha256(raw).hexdigest()
        self.s = raw.decode("utf-8-sig")
        self.pos = 0
        self.spans = {}
        for word in ("export", "default"):
            self.skip()
            m = re.match(word + r"\b", self.s[self.pos :])
            check(m, "export default 배열이 필요합니다")
            self.pos += len(word)
        self.events = self.value(())
        self.skip()
        if self.peek() == ";":
            self.pos += 1
            self.skip()
        check(self.pos == len(self.s) and type(self.events) is list, "unexpected JS")
        self.by_id = {}
        for i, e in enumerate(self.events):
            check(
                type(e) is dict and type(e.get("eventId")) is str and e["eventId"].strip(),
                "bad eventId",
            )
            check(e["eventId"] not in self.by_id, "duplicate eventId")
            self.by_id[e["eventId"]] = i
        json.dumps(self.events, allow_nan=False)

    def peek(self):
        return self.s[self.pos : self.pos + 1]

    def skip(self):
        self.pos = _TRIVIA.match(self.s, self.pos).end()

    def scalar(self):
        x, err, end = json5.parse(
            self.s, start=self.pos, consume_trailing=False, allow_duplicate_keys=False
        )
        check(
            err is None and type(x) not in (list, dict) and end > self.pos,
            f"invalid literal at {self.pos}",
        )
        self.pos = end
        return x

    def value(self, path):
        self.skip()
        token = self.peek()
        if token not in ("[", "{"):
            start = self.pos
            v = self.scalar()
            if path and path[-1] in ("anchor", "status"):
                self.spans[path] = (start, self.pos)
            return v
        obj = token == "{"
        end = "}" if obj else "]"
        self.pos += 1
        out = {} if obj else []
        self.skip()
        while self.peek() != end:
            if obj:
                m = _KEY.match(self.s, self.pos)
                if m:
                    k = m.group()
                    self.pos = m.end()
                else:
                    k = self.scalar()
                self.skip()
                check(
                    type(k) is str and k not in out and k != "__proto__" and self.peek() == ":",
                    "invalid or duplicate key",
                )
                self.pos += 1
                out[k] = self.value(path + (k,))
            else:
                out.append(self.value(path + (len(out),)))
            self.skip()
            if self.peek() == end:
                break
            check(self.peek() == ",", f"comma expected at {self.pos}")
            self.pos += 1
            self.skip()
        self.pos += 1
        return out

    def render(self, changes):
        edits = []
        expected = list(self.events)
        for ch in changes:
            i = self.by_id[ch["eventId"]]
            e = self.events[i]
            check(same({k: e[k] for k in ("views", "scenes")}, ch["before"]), "stale before")
            expected[i] = {**e, **ch["after"]}
            for path, (a, b) in self.spans.items():
                if path[:2] != (i, "views"):
                    continue
                old, new = e, expected[i]
                for k in path[1:]:
                    old, new = old[k], new[k]
                if not same(old, new):
                    token = json.dumps(new)
                    if self.s[a] == "'" and new == "verified":
                        token = "'verified'"
                    edits.append((a, b, token))
        s = self.s
        for a, b, v in sorted(edits, reverse=True):
            s = s[:a] + v + s[b:]
        raw = (codecs.BOM_UTF8 if self.raw.startswith(codecs.BOM_UTF8) else b"") + s.encode()
        check(same(Source(raw).events, expected), "render mismatch")
        return raw


@contextmanager
def exclusive(path):
    """잠금 파일을 만든 프로세스만 제거한다."""
    with Path(path).open("xb"):
        try:
            yield
        finally:
            Path(path).unlink(missing_ok=True)


def coverage(source, names, expected=None):
    names = list(names)
    indexes = [source.by_id[name] for name in names]
    wanted = list(source.by_id) if expected is None else list(expected)
    if not wanted or names != wanted:
        missing = sorted({source.by_id[k] for k in wanted} - set(indexes))
        spans = []
        for i in missing:
            if spans and spans[-1][1] + 1 == i:
                spans[-1][1] = i
            else:
                spans.append([i, i])
        ranges = ", ".join(str(a) if a == b else f"{a}-{b}" for a, b in spans)
        raise CheckError("범위 불일치. 누락 offset " + (ranges or "없음. 중복·초과·순서 확인"))


@contextmanager
def batch_lock(folder):
    # 실행 중 강제 종료되어도 커널이 잠금을 해제한다.
    import fcntl

    lock = Path(folder) / ".pov.lock"
    check(not lock.is_symlink(), "잠금 경로 오류")
    with lock.open("a+b") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
