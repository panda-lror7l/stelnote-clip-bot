import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/store.js";
import { matchVideo, normalizeTitle, similarity, runBackfill } from "../src/backfill.js";

const member = { id: "tabi", name: "아라하시 타비", channelId: "a6c4ddb09cdb160478996007bff35296" };

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-backfill-"));
}

const END = Date.parse("2026-12-14T23:40:00+09:00");

test("normalizeTitle / similarity", () => {
  assert.equal(normalizeTitle("[합방] 타비 방송! (2부)"), "합방타비방송2부");
  assert.equal(similarity("타비 방송", "타비 방송"), 1);
  assert.ok(similarity("타비 노래방", "타비노래방 2부") > 0.6);
  assert.ok(similarity("타비 방송", "리제 방송") < 0.4);
});

test("끝난 시각과 가까운 다시보기를 고른다", () => {
  const videos = [
    { videoNo: 10, title: "다른 날 방송", publishedAt: END + 26 * 3600 * 1000 },
    { videoNo: 20, title: "타비 방송", publishedAt: END + 4 * 60 * 1000 },
    { videoNo: 30, title: "타비 방송 2부", publishedAt: END + 40 * 60 * 1000 },
  ];
  const match = matchVideo({ endAt: END, title: "타비 방송" }, videos);
  assert.equal(match.videoNo, 20);
});

test("방송이 끝나기 전에 올라온 영상은 고르지 않는다", () => {
  const videos = [{ videoNo: 99, title: "타비 방송", publishedAt: END - 60 * 60 * 1000 }];
  assert.equal(matchVideo({ endAt: END, title: "타비 방송" }, videos), null);
});

test("이미 다른 세션이 쓴 영상은 건너뛴다", () => {
  const videos = [
    { videoNo: 20, title: "타비 방송", publishedAt: END + 4 * 60 * 1000 },
    { videoNo: 30, title: "타비 방송", publishedAt: END + 20 * 60 * 1000 },
  ];
  const match = matchVideo({ endAt: END, title: "타비 방송" }, videos, { used: new Set([20]) });
  assert.equal(match.videoNo, 30);
});

test("6시간 넘게 떨어져 있고 제목도 다르면 붙이지 않는다", () => {
  const videos = [{ videoNo: 7, title: "전혀 다른 방송", publishedAt: END + 20 * 3600 * 1000 }];
  assert.equal(matchVideo({ endAt: END, title: "타비 노래방" }, videos), null);
});

test("runBackfill — 끝난 세션에 주소를 채운다", async () => {
  const store = createStore({ dir: tmpDir(), now: () => END + 10 * 60 * 1000 });
  const session = store.startSession({ member, live: { liveId: "L1", title: "타비 방송", openAt: END - 3600 * 1000 }, at: END - 3600 * 1000 });
  store.addPeak(session.id, { at: END - 1800 * 1000, count: 30, ratio: 4, score: 30, reason: "채팅 4.0배" });
  store.endSession(session.id, END);

  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({
      code: 200,
      content: {
        data: [
          {
            videoNo: 16540256,
            videoTitle: "타비 방송",
            videoType: "REPLAY",
            publishDate: "2026-12-14 23:45:00",
            duration: 3600,
          },
        ],
      },
    }),
  });

  const result = await runBackfill({ store, fetchImpl, now: () => END + 10 * 60 * 1000 });
  assert.equal(result.checked, 1);
  assert.equal(result.filled.length, 1);
  assert.equal(result.filled[0].session.videoNo, 16540256);
  assert.equal(store.getSession(session.id).videoNo, 16540256);
});

test("runBackfill — 다시보기가 아직 없으면 다음 차례에 다시 본다", async () => {
  const store = createStore({ dir: tmpDir(), now: () => END + 5 * 60 * 1000 });
  const session = store.startSession({ member, live: { liveId: "L1", title: "타비 방송", openAt: END - 3600 * 1000 }, at: END - 3600 * 1000 });
  store.endSession(session.id, END);

  const fetchImpl = async () => ({ ok: true, json: async () => ({ code: 200, content: { data: [] } }) });
  const result = await runBackfill({ store, fetchImpl, now: () => END + 5 * 60 * 1000 });
  assert.equal(result.filled.length, 0);
  assert.equal(store.getSession(session.id).tried, 1);
});
