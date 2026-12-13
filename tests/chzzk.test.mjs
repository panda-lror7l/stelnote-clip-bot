import test from "node:test";
import assert from "node:assert/strict";
import { videoUrl, parseLiveStatus, parseVideos, fetchChannelVideos, fetchLiveStatus } from "../src/chzzk.js";

test("videoUrl — 치지직 형식 ?currentTime=초", () => {
  assert.equal(videoUrl(16540256, 2530), "https://chzzk.naver.com/video/16540256?currentTime=2530");
  assert.equal(videoUrl("16540256", -5), "https://chzzk.naver.com/video/16540256?currentTime=0");
  assert.equal(videoUrl("", 10), "");
});

test("parseLiveStatus — 방송 중", () => {
  const parsed = parseLiveStatus({
    code: 200,
    content: {
      status: "OPEN",
      liveTitle: "  타비 방송  ",
      chatChannelId: "N1H9",
      openDate: "2026-12-14 21:03:11",
      concurrentUserCount: 1234,
      liveId: "98765",
      liveCategoryValue: "음악",
    },
  });
  assert.equal(parsed.status, "OPEN");
  assert.equal(parsed.title, "타비 방송");
  assert.equal(parsed.chatChannelId, "N1H9");
  assert.equal(parsed.liveId, "98765");
  assert.equal(parsed.viewers, 1234);
  assert.equal(parsed.openAt, Date.parse("2026-12-14T21:03:11+09:00"));
});

test("parseLiveStatus — 방송 없음", () => {
  const parsed = parseLiveStatus({ code: 200, content: null });
  assert.equal(parsed.status, "");
  assert.equal(parsed.openAt, 0);
});

test("parseVideos — REPLAY 만, 최신순", () => {
  const videos = parseVideos({
    code: 200,
    content: {
      data: [
        {
          videoNo: 111,
          videoTitle: "어제 방송",
          videoType: "REPLAY",
          publishDate: "2026-12-13 23:40:00",
          duration: 7200,
          thumbnailImageUrl: "https://example.com/a.jpg",
        },
        { videoNo: 222, videoTitle: "클립", videoType: "CLIP", publishDate: "2026-12-14 01:00:00" },
        { videoNo: 333, videoTitle: "오늘 방송", videoType: "REPLAY", publishDate: "2026-12-14 22:10:00" },
      ],
    },
  });
  assert.deepEqual(
    videos.map((v) => v.videoNo),
    [333, 111]
  );
  assert.equal(videos[0].url, "https://chzzk.naver.com/video/333");
  assert.equal(videos[1].publishedAt, Date.parse("2026-12-13T23:40:00+09:00"));
});

test("fetchLiveStatus — 응답 코드가 200이 아니면 던진다", async () => {
  await assert.rejects(
    () => fetchLiveStatus("abc", { fetchImpl: async () => ({ ok: true, json: async () => ({ code: 404 }) }) }),
    /치지직 오류 404/
  );
});

test("fetchChannelVideos — size 는 30까지만", async () => {
  let seen = "";
  const fetchImpl = async (url) => {
    seen = url;
    return { ok: true, json: async () => ({ code: 200, content: { data: [] } }) };
  };
  await fetchChannelVideos("abc", { size: 99, fetchImpl });
  assert.match(seen, /size=30/);
  assert.match(seen, /sortType=LATEST/);
});
