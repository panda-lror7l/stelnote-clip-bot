"""공개 VOD의 서명 주소는 메모리에서만 사용한다."""

import hashlib
import json
import math
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
from contextlib import contextmanager
from http.client import HTTPException
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote, urlencode, urljoin, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

import numpy as np

from .files import atomic

HEADERS = {
    "Referer": "https://chzzk.naver.com/",
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
}
HOSTS = (
    "naver.com",
    "naver.net",
    "pstatic.net",
    "navercorp.com",
    "navercloud.com",
    "ncloud.com",
    "ntruss.com",
    "akamaized.net",
)
FAILURES = {
    "not_public",
    "deleted",
    "region_block",
    "live_rewind",
    "missing_inkey",
    "missing_metadata",
    "unsupported_playback",
    "unsupported_playlist",
    "unsupported_host",
    "http_denied",
    "http_error",
    "server_error",
    "remote_error",
    "remote_timeout",
    "remote_unavailable",
    "media_timeout",
    "ffmpeg_error",
    "truncated_audio",
    "network_error",
    "local_missing",
    "media_error",
    "analysis_error",
    "metadata_changed",
    "rate_limited",
    "cache_error",
}


class MediaError(Exception):
    pass


def safe_url(url):
    p = urlsplit(url)
    if (
        p.scheme != "https"
        or not p.hostname
        or p.port not in (None, 443)
        or p.username is not None
        or p.password is not None
        or any(ord(c) < 33 or c in '"\\' for c in url)
        or not any(p.hostname == h or p.hostname.endswith("." + h) for h in HOSTS)
    ):
        raise MediaError("unsupported_host")
    return url


class Redirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return super().redirect_request(req, fp, code, msg, headers, safe_url(newurl))


def fetch(url, byte_range=None):
    headers = HEADERS.copy()
    if byte_range:
        headers["Range"] = byte_range
    try:
        return build_opener(ProxyHandler({}), Redirect()).open(
            Request(safe_url(url), headers=headers), timeout=25
        )
    except HTTPError as exc:
        raise MediaError(
            {
                401: "http_denied",
                403: "http_denied",
                404: "deleted",
                410: "deleted",
                451: "region_block",
                429: "rate_limited",
            }.get(exc.code, "server_error" if 500 <= exc.code < 600 else "http_error")
        ) from None
    except (TimeoutError, OSError):
        raise MediaError("network_error") from None


def document(url):
    with fetch(url) as r:
        data = r.read(8 * 1024 * 1024 + 1)
        if len(data) > 8 * 1024 * 1024:
            raise MediaError("unsupported_playback")
        return data.decode("utf-8-sig"), safe_url(r.geturl())


def check_public(meta):
    if not isinstance(meta, dict):
        raise MediaError("missing_metadata")
    tags = {
        str(meta.get(k, "")).upper()
        for k in (
            "videoType",
            "type",
            "status",
            "videoStatus",
            "publishStatus",
            "accessType",
            "visibility",
        )
    }
    if "LIVE_REWIND" in tags or meta.get("liveRewind") is True:
        raise MediaError("live_rewind")
    if tags & {"DELETED", "REMOVED"} or meta.get("deleted") or meta.get("isDeleted"):
        raise MediaError("deleted")
    if tags & {"REGION_BLOCKED", "COUNTRY_BLOCKED", "REGION_BLOCK"} or any(
        meta.get(k)
        for k in (
            "regionBlocked",
            "isRegionBlocked",
            "countryBlocked",
            "isCountryBlocked",
            "blockedByCountry",
            "isBlockedByCountry",
        )
    ):
        raise MediaError("region_block")
    if (
        tags
        & {
            "PRIVATE",
            "UNPUBLISHED",
            "BLOCKED",
            "HIDDEN",
            "RESTRICTED",
            "SUBSCRIBER_ONLY",
            "UNLISTED",
            "PRIVATE_VIDEO",
            "ONLY_SUBSCRIBER",
            "NOT_PUBLIC",
        }
        or any(
            meta.get(k)
            for k in (
                "private",
                "isPrivate",
                "isBlocked",
                "isBlind",
                "isHidden",
                "isRemoved",
                "blocked",
                "blind",
                "adult",
                "isAdult",
                "isPaid",
                "drm",
                "isDrm",
                "loginRequired",
                "subscriberOnly",
                "isSubscriberOnly",
            )
        )
        or any(
            meta.get(k) is False
            for k in (
                "published",
                "isPublished",
                "public",
                "isPublic",
                "playable",
                "isPlayable",
                "available",
            )
        )
    ):
        raise MediaError("not_public")


def aslist(x):
    return x if isinstance(x, list) else [x] if isinstance(x, dict) else []


def _usable(u):
    return isinstance(u, str) and bool(u) and not u.endswith("/")


def _url_candidates(node, keys):
    for k in keys:
        v = node.get(k)
        if _usable(v):
            yield v
        elif isinstance(v, list):
            for item in v:
                cand = item.get("value") if isinstance(item, dict) else item
                if _usable(cand):
                    yield cand


def _rep_url(r, ad=None):
    # baseURL 배열과 otherAttributes의 재생 주소를 함께 확인한다.
    direct = ("m3u8", "m3u", "playlist", "playUrl", "baseURL", "baseUrl", "url")
    for node, keys in (
        (r, direct),
        (r.get("otherAttributes") or {}, ("m3u8", "m3u", "mpd")),
    ):
        for cand in _url_candidates(node, keys):
            return cand
    if isinstance(ad, dict):
        for node, keys in (
            (ad, direct),
            (ad.get("otherAttributes") or {}, ("m3u8", "m3u", "mpd")),
        ):
            for cand in _url_candidates(node, keys):
                return cand
    return None


def select_stream(play):
    check_public(play)
    body = play.get("content") or play.get("result") or play
    check_public(body)
    periods = aslist(body.get("period") or body.get("periods"))
    if len(periods) != 1:
        raise MediaError("unsupported_playback")
    choices = []
    for ad in aslist(periods[0].get("adaptationSet") or periods[0].get("adaptationSets")):
        if ad.get("contentProtection") or ad.get("drm"):
            continue
        for r in aslist(ad.get("representation") or ad.get("representations")):
            if r.get("contentProtection") or r.get("drm"):
                continue
            url = _rep_url(r, ad)
            if not url:
                continue
            path = urlsplit(url).path.lower()
            suffix = (
                "audio/mp4"
                if path.endswith((".m4a", ".m4s", ".aac"))
                else "video/mp4"
                if path.endswith(".mp4")
                else ""
            )
            mime = str(r.get("mimeType") or ad.get("mimeType") or suffix).lower()
            if path.endswith(".mpd"):
                continue  # DASH 목록 제외
            is_hls = (
                mime
                in (
                    "video/mp2t",
                    "audio/mp2t",
                    "application/x-mpegurl",
                    "application/vnd.apple.mpegurl",
                )
                or ".m3u8" in path
                or path.endswith(".m3u")
            )
            if not is_hls and mime not in ("video/mp4", "audio/mp4"):
                continue
            try:
                bw = int(r.get("bandwidth") or r.get("bitrate") or 10**10)
            except (TypeError, ValueError):
                bw = 10**10
            # 오디오 단일 파일, 오디오 스트림, 영상 순으로 고른다.
            rank = (
                0 if (mime == "audio/mp4" and not is_hls) else 1 if mime.startswith("audio/") else 2
            )
            choices.append((rank, bw, is_hls, url))
    if not choices:
        raise MediaError("unsupported_playback")
    _, _, hls, url = min(choices)
    return hls, safe_url(url)


def video_metadata(no):
    """v3를 먼저 확인하고 구형 응답은 v2에서 찾는다."""
    failure = None
    for version in ("v3", "v2"):
        try:
            raw, _ = document(
                f"https://api.chzzk.naver.com/service/{version}/videos/" + quote(no, safe="")
            )
            data = json.loads(raw)
        except MediaError as exc:
            if str(exc) in {"rate_limited", "region_block", "http_denied", "not_public"}:
                raise
            if failure not in {"network_error", "server_error", "media_timeout"}:
                failure = str(exc)
            continue
        except (ValueError, TypeError):
            failure = failure or "missing_metadata"
            continue
        content = data.get("content") if isinstance(data, dict) else None
        if isinstance(content, dict):
            return data
        failure = failure or "missing_metadata"
    raise MediaError(failure if failure in FAILURES else "missing_metadata")


def resolve(no, duration):
    resp = video_metadata(no)
    check_public(resp)
    meta = resp.get("content")
    check_public(meta)
    if str(meta.get("videoNo", no)) != no or (
        meta.get("duration") is not None and abs(float(meta["duration"]) - duration) > 2
    ):
        raise MediaError("metadata_changed")
    if not meta.get("inKey"):
        raise MediaError("missing_inkey")
    if not meta.get("videoId"):
        raise MediaError("missing_metadata")
    url = "https://apis.naver.com/neonplayer/vodplay/v2/playback/" + quote(
        str(meta["videoId"]), safe=""
    )
    raw, _ = document(url + "?" + urlencode({"key": meta["inKey"]}))
    hls, path = select_stream(json.loads(raw))
    return hls, path, str(meta["videoId"])


URI = re.compile(r'\bURI="([^"]+)"')


def join_uri(base, value):
    """상대 경로에 쿼리가 없을 때만 상위 목록의 쿼리를 이어받는다."""
    resolved = urljoin(base, value)
    rel = urlsplit(value)
    if rel.scheme == "" and rel.netloc == "" and "?" not in value:
        query = urlsplit(base).query
        if query:
            part = urlsplit(resolved)
            resolved = urlunsplit((part.scheme, part.netloc, part.path, query, part.fragment))
    return resolved


def playlist(url, depth=0):
    if depth > 2:
        raise MediaError("unsupported_playlist")
    text, base = document(url)
    rows = [x.strip() for x in text.splitlines() if x.strip()]
    if not rows or rows[0] != "#EXTM3U":
        raise MediaError("unsupported_playlist")
    audio = []
    variants = []
    for i, row in enumerate(rows):
        if row.startswith("#EXT-X-MEDIA:") and "TYPE=AUDIO" in row and URI.search(row):
            audio.append(URI.search(row).group(1))
        if row.startswith("#EXT-X-STREAM-INF:") and i + 1 < len(rows):
            bw = re.search(r"\bBANDWIDTH=(\d+)", row)
            variants.append((int(bw.group(1)) if bw else 10**10, rows[i + 1]))
    if audio or variants:
        nxt = audio[0] if audio else min(variants)[1]
        return playlist(safe_url(join_uri(base, nxt)), depth + 1)
    if "#EXT-X-ENDLIST" not in rows or not any(row.startswith("#EXTINF:") for row in rows):
        raise MediaError("unsupported_playlist")
    return rows, base


def rewrite(rows, base, register):
    def uri(value):
        return register(safe_url(join_uri(base, value)))

    result = []
    for row in rows:
        if not row.startswith("#"):
            row = uri(row)
        elif row.startswith(("#EXT-X-KEY:", "#EXT-X-MAP:")):
            if row.startswith("#EXT-X-KEY:") and (
                "METHOD=NONE" not in row
                and (
                    "METHOD=AES-128" not in row
                    or ("KEYFORMAT=" in row and 'KEYFORMAT="identity"' not in row)
                )
            ):
                raise MediaError("unsupported_playlist")
            if "URI=" in row and not URI.search(row):
                raise MediaError("unsupported_playlist")
            row = URI.sub(lambda m: 'URI="' + uri(m.group(1)) + '"', row)
        elif (
            "URI=" in row
            or row.startswith(("#EXT-X-GAP", "#EXT-X-SKIP", "#EXT-X-DISCONTINUITY:"))
            or row == "#EXT-X-DISCONTINUITY"
        ):
            raise MediaError("unsupported_playlist")
        result.append(row)
    return ("\n".join(result) + "\n").encode()


def slice_vod(rows, start, span):
    """EXTINF로 앞 조각부터 자른 뒤 남은 시간은 디코딩해서 버린다."""
    header = ["#EXTM3U"]
    pending = []
    segments = []
    elapsed = 0.0
    seconds = None
    seq = 0
    for row in rows[1:]:
        if row.startswith(
            (
                "#EXT-X-DISCONTINUITY",
                "#EXT-X-GAP",
                "#EXT-X-SKIP",
                "#EXT-X-BYTERANGE",
                "#EXT-X-PART:",
            )
        ):
            raise MediaError("unsupported_playlist")
        if row.startswith("#EXT-X-MEDIA-SEQUENCE:"):
            seq = int(row.split(":")[1])
        elif row.startswith(
            ("#EXT-X-TARGETDURATION:", "#EXT-X-VERSION:", "#EXT-X-INDEPENDENT-SEGMENTS")
        ):
            header.append(row)
        elif row.startswith("#EXTINF:"):
            seconds = float(row.split(":")[1].split(",")[0])
            if not math.isfinite(seconds) or seconds <= 0:
                raise MediaError("unsupported_playlist")
            pending.append(row)
        elif row.startswith(("#EXT-X-KEY:", "#EXT-X-MAP:")):
            pending.append(row)
        elif not row.startswith("#"):
            if seconds is None:
                raise MediaError("unsupported_playlist")
            segments.append((elapsed, pending + [row]))
            elapsed += seconds
            seconds = None
            pending = []
    if not segments or elapsed < start + span - 0.05:
        raise MediaError("truncated_audio")
    index = max(0, max(i for i, (t, _) in enumerate(segments) if t <= start) - 1)
    header.append(f"#EXT-X-MEDIA-SEQUENCE:{seq + index}")
    state = {}
    for _, tags in segments[:index]:
        for tag in tags:
            if tag.startswith(("#EXT-X-KEY:", "#EXT-X-MAP:")):
                state[tag.split(":")[0]] = tag
    chosen = header + list(state.values())
    for t, tags in segments[index:]:
        if t > start + span + 1:
            break
        chosen.extend(tags)
    return chosen + ["#EXT-X-ENDLIST"], round(start - segments[index][0], 6)


class LoopServer(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, *_):
        pass


@contextmanager
def bridge(hls, url, start, span):
    """FFmpeg에는 임시 루프백 경로만 전달한다."""
    routes = {}
    failures = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            if self.path not in routes:
                self.send_error(404)
                return
            resource = routes[self.path]
            if isinstance(resource, bytes):
                self.send_response(200)
                self.send_header("Content-Type", "application/vnd.apple.mpegurl")
                self.send_header("Content-Length", str(len(resource)))
                self.end_headers()
                self.wfile.write(resource)
                return
            try:
                with fetch(resource, self.headers.get("Range")) as stream:
                    self.send_response(stream.status)
                    for key in ("Content-Length", "Content-Type", "Content-Range", "Accept-Ranges"):
                        if stream.headers.get(key):
                            self.send_header(key, stream.headers[key])
                    self.end_headers()
                    while chunk := stream.read(65536):
                        self.wfile.write(chunk)
            except (BrokenPipeError, ConnectionResetError):
                return
            except (HTTPException, OSError, ValueError, MediaError) as exc:
                failures.append(str(exc) if isinstance(exc, MediaError) else "network_error")
                self.send_error(502)

    with LoopServer(("127.0.0.1", 0), Handler) as server:
        prefix = "/" + secrets.token_hex(16) + "/"

        def register(resource, suffix=None):
            if not suffix:
                suffix = Path(urlsplit(resource).path).suffix.lower()
                if suffix not in (".ts", ".m4s", ".mp4", ".aac", ".m4a", ".key", ".mp3"):
                    suffix = ".ts"
            path = prefix + str(len(routes)) + suffix
            routes[path] = resource
            return "http://127.0.0.1:" + str(server.server_port) + path

        if hls:
            rows, base = playlist(url)
            selected, seek = slice_vod(rows, start, span)
            local = register(rewrite(selected, base, register), ".m3u8")
        else:
            local, seek = register(url, ".mp4"), start
        thread = threading.Thread(
            target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
        )
        thread.start()
        try:
            yield local, seek
        finally:
            server.shutdown()
            thread.join()
            if failures:
                raise MediaError(failures[0])


def decode(path, start, cfg, remote=False):
    opts = ["-protocol_whitelist", "http,tcp,crypto" if remote else "file"]
    if remote:
        opts += ["-rw_timeout", "30000000"]
    else:
        opts += ["-f", "wav" if path.suffix.lower() == ".wav" else "flac"]
    seek = ["-ss", str(start)]
    if remote and str(path).endswith(".m3u8"):
        source = ["-i", str(path), *seek]
    else:
        source = [*seek, "-i", str(path)]
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-xerror",
        "-threads",
        "1",
        *opts,
        *source,
        "-t",
        str(cfg.span),
        "-map",
        "0:a:0",
        "-vn",
        "-sn",
        "-dn",
        "-ac",
        "1",
        "-ar",
        str(cfg.rate),
        "-f",
        "s16le",
        "pipe:1",
    ]
    try:
        proc = subprocess.run(
            cmd,
            check=False,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=cfg.timeout,
            env={"PATH": os.environ.get("PATH", os.defpath), "LC_ALL": "C"},
        )
    except subprocess.TimeoutExpired:
        raise MediaError("media_timeout") from None
    if proc.returncode:
        raise MediaError("ffmpeg_error")
    expected = cfg.span * cfg.rate * 2
    data = proc.stdout
    if len(data) != expected:
        # FFmpeg 9의 AAC 끝부분 오차는 최대 16ms까지만 보정한다.
        tolerance = 2 * max(1, cfg.rate * 16 // 1000)
        if abs(len(data) - expected) > tolerance:
            raise MediaError("truncated_audio")
        data = data[:expected] if len(data) > expected else data + b"\0" * (expected - len(data))
    return data


class Audio:
    def __init__(self, cache, cfg, local=None):
        if not shutil.which("ffmpeg"):
            raise ValueError("ffmpeg 실행 파일이 필요합니다")
        self.cfg = cfg
        self.local = Path(local) if local else None
        self.cache = Path(cache)
        self.cache.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.sources = {}
        self.hits = self.misses = 0

    def get(self, v, start):
        no = v["videoId"]
        cfg = self.cfg
        if not re.fullmatch(r"[0-9]+", no):
            raise MediaError("missing_metadata")
        key = (no, v["duration"])
        if key not in self.sources:
            if self.local:
                path = next(
                    (p for p in (self.local / (no + s) for s in (".wav", ".flac")) if p.is_file()),
                    None,
                )
                if not path:
                    raise MediaError("local_missing")
                with path.open("rb") as f:
                    tag = hashlib.file_digest(f, "sha256").hexdigest()
                self.sources[key] = (False, path, "local:" + tag)
            else:
                time.sleep(cfg.pause)
                self.sources[key] = resolve(*key)
        hls, url, tag = self.sources[key]
        blob = json.dumps(["pcm-v2", no, tag, v["duration"], cfg.rate, start, cfg.span]).encode()
        path = self.cache / (hashlib.sha256(blob).hexdigest() + ".s16")
        size = cfg.rate * cfg.span * 2
        if path.is_file() and path.stat().st_size == size + 32:
            raw = path.read_bytes()
            if hashlib.sha256(raw[32:]).digest() == raw[:32]:
                self.hits += 1
                return np.frombuffer(raw[32:], dtype="<i2").astype("f") / 32768
        self.misses += 1
        if self.local:
            data = decode(url, start, cfg)
        else:
            time.sleep(cfg.pause)
            with bridge(hls, url, start, cfg.span) as (local, seek):
                data = decode(local, seek, cfg, True)
        try:
            atomic(path, hashlib.sha256(data).digest() + data)
        except OSError:
            raise MediaError("cache_error") from None
        return np.frombuffer(data, dtype="<i2").astype("f") / 32768
