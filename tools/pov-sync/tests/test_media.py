import io
import json
import re
import subprocess

import numpy as np
import pytest

from povsync import media
from povsync.config import Config


@pytest.mark.parametrize(
    "case,reason",
    [
        ({"videoType": "LIVE_REWIND"}, "live_rewind"),
        ({"isDeleted": True}, "deleted"),
        ({"public": False}, "not_public"),
        ({"regionBlocked": True}, "region_block"),
        ({"duration": 200}, "metadata_changed"),
        ({}, "missing_inkey"),
    ],
)
def test_blocked(monkeypatch, case, reason):
    monkeypatch.setattr(media, "document", lambda _: (json.dumps({"content": case}), ""))
    with pytest.raises(media.MediaError, match=reason):
        media.resolve("100", 100)


def test_select_and_absolute_urls(monkeypatch):
    root = "https://a.pstatic.net/foo/"

    def document(url):
        if "api.chzzk." in url:
            return json.dumps({"content": {"videoId": "v", "inKey": "dummy"}}), url
        if "neonplayer" in url:
            return json.dumps(
                {
                    "period": [
                        {
                            "adaptationSet": [
                                {
                                    "representation": [
                                        {
                                            "mimeType": "video/mp2t",
                                            "m3u8": root + "a.m3u8",
                                            "bandwidth": 10,
                                        },
                                        {
                                            "mimeType": "video/mp4",
                                            "baseURL": root + "b.mp4",
                                            "bandwidth": 20,
                                        },
                                    ]
                                }
                            ]
                        }
                    ]
                }
            ), url
        if url.endswith("a.m3u8"):
            return "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=20\nsmall.m3u8", url
        return (
            '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="../key"\n#EXTINF:5,\nseg.ts\n#EXT-X-ENDLIST',
            url,
        )

    monkeypatch.setattr(media, "document", document)
    hls, url, _ = media.resolve("10", 12)
    assert hls and url == root + "a.m3u8"
    txt = media.rewrite(*media.playlist(url), lambda x: x)
    assert b"https://a.pstatic.net/key" in txt and (root + "seg.ts").encode() in txt
    for u in (
        "http://a.naver.com/test",
        "file:///tmp/key",
        "https://a.naver.com.example.org/",
        "https://127.0.0.1/test",
        "https://a.naver.com@outside.org/",
    ):
        with pytest.raises(media.MediaError):
            media.safe_url(u)


class Blob(io.BytesIO):
    def __init__(self, data, byte_range):
        start = 0
        self.status = 200
        self.headers = {"Accept-Ranges": "bytes"}
        if byte_range:
            start = int(re.match(r"bytes=(\d+)-", byte_range).group(1))
            self.status = 206
            self.headers["Content-Range"] = f"bytes {start}-{len(data) - 1}/{len(data)}"
        self.headers["Content-Length"] = str(len(data) - start)
        super().__init__(data[start:])


@pytest.mark.parametrize("hls", [False, True])
def test_relay_ffmpeg_seek(monkeypatch, tmp_path, hls):
    cfg = Config(window=60, radius=2)
    x = np.random.default_rng(17).normal(0, 0.06, cfg.rate * 100).astype("f")
    output = tmp_path / ("test.m3u8" if hls else "test.mp4")
    spec = (
        ["-f", "hls", "-hls_time", "5", "-hls_list_size", "0"]
        if hls
        else ["-movflags", "+faststart"]
    )
    subprocess.run(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-f",
            "f32le",
            "-ar",
            "8000",
            "-ac",
            "1",
            "-i",
            "pipe:0",
            "-ar",
            "32000",
            "-c:a",
            "aac",
            *spec,
            str(output),
        ],
        check=True,
        input=x.tobytes(),
    )
    url = "https://test.naver.com/" + output.name
    monkeypatch.setattr(media, "document", lambda _: (output.read_text(), url))

    def mock(u, byte_range=None):
        return Blob((tmp_path / u.rsplit("/", 1)[-1]).read_bytes(), byte_range)

    monkeypatch.setattr(media, "fetch", mock)
    with media.bridge(hls, url, 22, cfg.span) as (path, seek):
        data = media.decode(path, seek, cfg, True)
    y = np.frombuffer(data, "<i2").astype("f") / 32768
    ref = x[22 * 8000 : (22 + cfg.span) * 8000]
    from scipy.signal import correlate

    peak = int(np.argmax(correlate(y, ref, method="fft"))) - len(ref) + 1
    assert abs(peak) < cfg.rate * 0.15


def _playback(root):
    return {
        "period": [
            {
                "adaptationSet": [
                    {
                        "mimeType": "video/mp4",
                        "representation": [
                            {
                                "mimeType": "video/mp4",
                                "bandwidth": 8197000,
                                "baseURL": [{"value": root + "video.mp4"}],
                            }
                        ],
                    },
                    {
                        "mimeType": "video/mp2t",
                        "representation": [
                            {
                                "mimeType": None,
                                "bandwidth": 172000,
                                "baseURL": [{"value": root + "hls/"}],
                                "otherAttributes": {"m3u": root + "hls/media.m3u8?__gda__=tok"},
                            }
                        ],
                    },
                    {
                        "mimeType": "audio/mp4",
                        "representation": [
                            {
                                "mimeType": "audio/mp4",
                                "bandwidth": 128000,
                                "baseURL": [{"value": root + "audio.m4a?__gda__=tok"}],
                                "otherAttributes": {
                                    "m3u": root + "cmaf/media.m3u8?__gda__=tok",
                                    "mpd": root + "cmaf/manifest.mpd?__gda__=tok",
                                },
                            }
                        ],
                    },
                ]
            }
        ]
    }


def test_metadata_v3_with_v2_fallback(monkeypatch):
    root = "https://a.pstatic.net/foo/"
    calls = []

    def document(url):
        calls.append(url)
        if "service/v3/videos/" in url:
            raise media.MediaError("http_error")
        if "service/v2/videos/" in url:
            return json.dumps(
                {
                    "content": {
                        "videoNo": "100",
                        "videoId": "vid",
                        "inKey": "dummy",
                        "duration": 100,
                        "videoType": "REPLAY",
                    }
                }
            ), url
        if "neonplayer" in url:
            return json.dumps(_playback(root)), url
        raise AssertionError(url)

    monkeypatch.setattr(media, "document", document)
    hls, url, tag = media.resolve("100", 100)
    assert (hls, url, tag) == (False, root + "audio.m4a?__gda__=tok", "vid")
    assert "service/v3/videos/100" in calls[0] and "service/v2/videos/100" in calls[1]


def test_metadata_fallback_on_empty_v3_and_error_on_both(monkeypatch):
    root = "https://a.pstatic.net/foo/"
    seen = []

    def document(url):
        seen.append(url)
        if "service/v3/videos/" in url:
            return json.dumps({"code": 404, "content": None}), url
        if "service/v2/videos/" in url:
            return json.dumps(
                {"content": {"videoNo": "100", "videoId": "vid", "inKey": "k", "duration": 100}}
            ), url
        if "neonplayer" in url:
            return json.dumps(_playback(root)), url
        raise AssertionError(url)

    monkeypatch.setattr(media, "document", document)
    assert media.resolve("100", 100) == (False, root + "audio.m4a?__gda__=tok", "vid")
    assert len(seen) == 3

    def deny(_):
        raise media.MediaError("http_error")

    monkeypatch.setattr(media, "document", deny)
    with pytest.raises(media.MediaError, match="http_error"):
        media.resolve("100", 100)


def test_neonplayer_shapes_prefer_progressive_audio_m4a():
    root = "https://a.pstatic.net/foo/"
    hls, url = media.select_stream(_playback(root))
    assert (hls, url) == (False, root + "audio.m4a?__gda__=tok")

    # 상위 MIME과 otherAttributes.m3u로 대체한다.
    play = {
        "period": [
            {
                "adaptationSet": [
                    {
                        "mimeType": "video/mp2t",
                        "representation": [
                            {
                                "mimeType": None,
                                "bandwidth": 172000,
                                "baseURL": [{"value": root + "hls/"}],
                                "otherAttributes": {"m3u": root + "a/media.m3u8"},
                            }
                        ],
                    },
                    {
                        "mimeType": "audio/mp4",
                        "representation": [
                            {
                                "mimeType": "audio/mp4",
                                "bandwidth": 999999,
                                "baseURL": [{"value": root + "audio.m4a"}],
                            },
                            {
                                "mimeType": "audio/mp4",
                                "bandwidth": 64000,
                                "otherAttributes": {"m3u": root + "audio/media.m3u8"},
                            },
                        ],
                    },
                ]
            }
        ]
    }
    assert media.select_stream(play) == (False, root + "audio.m4a")

    # HLS 오디오만 있는 경우.
    play["period"][0]["adaptationSet"][1]["representation"] = [
        {
            "mimeType": None,
            "bandwidth": 128000,
            "otherAttributes": {"m3u": root + "audio/media.m3u8"},
        }
    ]
    assert media.select_stream(play) == (True, root + "audio/media.m3u8")

    # DASH 목록을 단일 파일로 해석하지 않는다.
    dash_only = {
        "period": [
            {
                "adaptationSet": [
                    {
                        "mimeType": "audio/mp4",
                        "representation": [
                            {
                                "mimeType": None,
                                "otherAttributes": {"mpd": root + "audio/manifest.mpd"},
                            }
                        ],
                    }
                ]
            }
        ]
    }
    with pytest.raises(media.MediaError, match="unsupported_playback"):
        media.select_stream(dash_only)


def test_hls_query_token_propagation():
    base = "https://a.pstatic.net/foo/list.m3u8?__gda__=abc,def"
    rows = [
        "#EXTM3U",
        '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
        '#EXT-X-MAP:URI="init.mp4"',
        "#EXTINF:4.0,",
        "seg0.ts",
        "#EXTINF:4.0,",
        "seg1.ts?token=own",
        "#EXTINF:4.0,",
        "https://b.pstatic.net/abs.ts",
        "#EXT-X-ENDLIST",
    ]
    text = media.rewrite(rows, base, lambda x: x).decode()
    assert "https://a.pstatic.net/foo/seg0.ts?__gda__=abc,def" in text
    assert "https://a.pstatic.net/foo/seg1.ts?token=own" in text
    assert "https://b.pstatic.net/abs.ts\n" in text and "abs.ts?__gda__" not in text
    assert 'URI="https://a.pstatic.net/foo/key.bin?__gda__=abc,def"' in text
    assert 'URI="https://a.pstatic.net/foo/init.mp4?__gda__=abc,def"' in text


def test_playlist_variant_keeps_parent_query(monkeypatch):
    base = "https://a.pstatic.net/foo/master.m3u8?__gda__=tok"
    seen = []

    def document(url):
        seen.append(url)
        if url == base:
            return "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=20\nsmall.m3u8\n", url
        if url == "https://a.pstatic.net/foo/small.m3u8?__gda__=tok":
            return "#EXTM3U\n#EXTINF:4.0,\nseg.ts\n#EXT-X-ENDLIST\n", url
        raise AssertionError(url)

    monkeypatch.setattr(media, "document", document)
    rows, got = media.playlist(base)
    assert got == "https://a.pstatic.net/foo/small.m3u8?__gda__=tok"
    assert "seg.ts" in rows and len(seen) == 2


def test_decode_tolerates_tiny_tail_mismatch(tmp_path, monkeypatch):
    import types

    cfg = Config(window=60, radius=2)
    expected = cfg.span * cfg.rate * 2
    tolerance = 2 * (cfg.rate * 16 // 1000)
    assert tolerance == 256
    payload = b"\x11\x22" * (expected // 2)
    path = tmp_path / "a.wav"
    path.write_bytes(b"")
    state = {"stdout": payload}

    def run(*args, **kwargs):
        return types.SimpleNamespace(returncode=0, stdout=state["stdout"])

    monkeypatch.setattr(media.subprocess, "run", run)

    # 끝이 16샘플 짧으면 0으로 채운다.
    state["stdout"] = payload[:-32]
    out = media.decode(path, 0, cfg)
    assert len(out) == expected and out[:-32] == payload[:-32] and out[-32:] == b"\0" * 32

    # 조금 길면 초과분을 자른다.
    state["stdout"] = payload + b"\x33" * 64
    assert media.decode(path, 0, cfg) == payload

    # 정확히 16ms인 경계도 허용한다.
    state["stdout"] = payload[:-tolerance]
    out = media.decode(path, 0, cfg)
    assert len(out) == expected and out[-tolerance:] == b"\0" * tolerance

    # 허용 범위를 넘으면 거부한다.
    state["stdout"] = payload[: -(tolerance + 2)]
    with pytest.raises(media.MediaError, match="truncated_audio"):
        media.decode(path, 0, cfg)
    state["stdout"] = payload + b"\x33" * (tolerance + 2)
    with pytest.raises(media.MediaError, match="truncated_audio"):
        media.decode(path, 0, cfg)


def test_hls_slice_keeps_key_sequence_and_map():
    rows = (
        "#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXT-X-MEDIA-SEQUENCE:20\n"
        '#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXT-X-MAP:URI="bootstrap.mp4"\n'
        + "".join(f"#EXTINF:5,\n{i}.ts\n" for i in range(30))
        + "#EXT-X-ENDLIST"
    ).splitlines()
    selected, seek = media.slice_vod(rows, 36, 64)
    assert "#EXT-X-MEDIA-SEQUENCE:26" in selected and seek == 6
    assert "5.ts" not in selected and "6.ts" in selected and "21.ts" not in selected
    assert rows[3] in selected and rows[4] in selected


def test_cache_read_rechecks_visibility_and_integrity(tmp_path, monkeypatch):
    cfg = Config(window=60, radius=2, pause=0)
    v = {"videoId": "123", "duration": 100}
    import hashlib

    tag = "mock"
    blob = json.dumps(["pcm-v2", "123", tag, 100, cfg.rate, 0, cfg.span]).encode()
    path = tmp_path / (hashlib.sha256(blob).hexdigest() + ".s16")
    pcm = b"\0" * (cfg.rate * cfg.span * 2)
    path.write_bytes(hashlib.sha256(pcm).digest() + pcm)
    monkeypatch.setattr(media, "resolve", lambda *_: (False, "https://a.naver.com/f.mp4", tag))
    audio = media.Audio(tmp_path, cfg)
    assert len(audio.get(v, 0)) == cfg.rate * cfg.span and audio.hits == 1

    def denied(*_):
        raise media.MediaError("not_public")

    monkeypatch.setattr(media, "resolve", denied)
    with pytest.raises(media.MediaError, match="not_public"):
        media.Audio(tmp_path, cfg).get(v, 0)
    path.write_bytes(b"!" * 32 + pcm)
    monkeypatch.setattr(media, "decode", denied)
    with pytest.raises(media.MediaError, match="not_public"):
        audio.get(v, 0)
