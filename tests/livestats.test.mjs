import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/store.js";
import { createCollector } from "../src/collector.js";
import { buildLiveStats, fireIndexOf, liveRow, windowSummary, SAMPLE_SEC } from "../src/livestats.js";

const NOW = Date.parse("2026-12-14T21:00:00+09:00");
const tabi = { id: "tabi", name: "아라하시 타비", color: "#a9e5ff", channelId: "a6c4ddb09cdb160478996007bff35296" };
const nana = { id: "nana", name: "하나코 나나", color: "#ff8ca1", channelId: "4d812b586ff63f8a2946e64fa860bbf5" };

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-live-"));
}

/** 10초 칸 18개 — 앞 12칸은 평소(5), 뒤 6칸(최근 1분)은 지금(10). 후원은 마지막 칸에만. */
function series({ base = 5, recent = 10, laugh = 0, donations = 0 } = {}) {
  const list = [];
  for (let i = 0; i < 18; i += 1) {
    const isRecent = i >= 12;
    list.push({
      at: NOW - 170000 + i * 10000,
      count: isRecent ? recent : base,
      laugh: isRecent ? laugh : 0,
      question: 0,
      donations: i === 17 ? donations : 0,
    });
  }
  return list;
}

test("최근 1분 채팅과 평소 대비를 분당으로 환산한다", () => {
  const summary = windowSummary(series({ base: 5, recent: 10, laugh: 4, donations: 1 }), { now: NOW });
  assert.equal(summary.windows, 6);
  assert.equal(summary.sampleSec, 60);
  assert.equal(summary.chatPerMin, 60);
  assert.equal(summary.baselinePerMin, 30);
  assert.equal(summary.ratio, 2);
  assert.equal(summary.laughShare, 0.4);
  assert.equal(summary.donations, 1);
});

test("방금 붙어 1분이 안 됐으면 그만큼만 나눈다", () => {
  const windows = [
    { at: NOW - 20000, count: 10 },
    { at: NOW - 10000, count: 10 },
    { at: NOW - 0, count: 10 },
  ];
  const summary = windowSummary(windows, { now: NOW + 1 });
  assert.equal(summary.windows, 3);
  assert.equal(summary.sampleSec, 30);
  assert.equal(summary.chatPerMin, 60);
  assert.equal(summary.baselinePerMin, 0);
  assert.equal(summary.ratio, null);
});

test("1분이 지난 칸은 최근에서 빠지고 평소 쪽으로 넘어간다", () => {
  const windows = series({ base: 5, recent: 10 });
  const summary = windowSummary(windows, { now: NOW + 60000 });
  assert.equal(summary.chatPerMin, 0, "최근 1분에 칸이 없으면 0");
  assert.equal(summary.baselinePerMin, 45, "남은 칸 중 최근 12칸의 가운데값(5·10 섞임)을 분당으로");
  assert.equal(summary.sampleSec, 0);
});

test("칸이 없으면 0과 null 로 답한다", () => {
  const summary = windowSummary([], { now: NOW });
  assert.equal(summary.chatPerMin, 0);
  assert.equal(summary.baselinePerMin, 0);
  assert.equal(summary.ratio, null);
  assert.equal(summary.laughShare, 0);
  assert.equal(summary.sampleSec, 0);
});

test("화력 지수는 0~100 안에 들어온다", () => {
  assert.equal(fireIndexOf({ ratio: 3, chatPerMin: 150, laughShare: 0.5, donations: 3 }), 100);
  assert.equal(fireIndexOf({ ratio: null, chatPerMin: 0, laughShare: 0, donations: 0 }), 0);
  assert.equal(fireIndexOf({}), 0);
  const middle = fireIndexOf({ ratio: 2, chatPerMin: 60, laughShare: 0.4, donations: 1 });
  assert.ok(middle > 20 && middle < 80, `가운데 값 ${middle}`);
});

test("멤버 한 줄에는 방송 정보와 화력이 함께 담긴다", () => {
  const row = liveRow({
    member: tabi,
    live: { viewers: 3378, category: "talk", title: "제목" },
    session: { title: "명조 공방 같이 보기 !", openAt: NOW - 3600000 },
    peaks: 2,
    windows: series({ base: 5, recent: 10 }),
    now: NOW,
  });
  assert.equal(row.member, "tabi");
  assert.equal(row.name, "아라하시 타비");
  assert.equal(row.color, "#a9e5ff");
  assert.equal(row.title, "명조 공방 같이 보기 !");
  assert.equal(row.category, "talk");
  assert.equal(row.viewers, 3378);
  assert.equal(row.durationMin, 60);
  assert.equal(row.peaks, 2);
  assert.equal(row.chatPerMin, 60);
  assert.equal(row.ratio, 2);
  assert.equal(row.url, "https://chzzk.naver.com/live/a6c4ddb09cdb160478996007bff35296");
  assert.ok(Number.isInteger(row.fireIndex));
});

test("생방 목록은 화력 지수 높은 순으로, 아무도 없으면 빈 배열", () => {
  const cold = liveRow({ member: nana, live: { viewers: 10 }, session: { openAt: NOW - 600000 }, windows: [], now: NOW });
  const hot = liveRow({
    member: tabi,
    live: { viewers: 3000 },
    session: { openAt: NOW - 600000 },
    windows: series({ base: 5, recent: 40, laugh: 20, donations: 2 }),
    now: NOW,
  });

  const stats = buildLiveStats({ rows: [cold, hot], monitored: 15, now: NOW });
  assert.equal(stats.ok, true);
  assert.equal(stats.monitored, 15);
  assert.equal(stats.liveCount, 2);
  assert.equal(stats.sampleSec, SAMPLE_SEC);
  assert.equal(stats.updatedAt, new Date(NOW).toISOString());
  assert.equal(stats.members[0].member, "tabi");
  assert.equal(stats.members[1].member, "nana");

  const empty = buildLiveStats({ rows: [], monitored: 15, now: NOW });
  assert.equal(empty.liveCount, 0);
  assert.deepEqual(empty.members, []);
});

function liveFetch(status = "OPEN") {
  return async (url) => {
    if (url.includes("/live-status")) {
      return {
        ok: true,
        json: async () => ({
          code: 200,
          content:
            status === "OPEN"
              ? {
                  status: "OPEN",
                  liveTitle: "테스트 방송",
                  chatChannelId: "CH1",
                  liveId: "L1",
                  openDate: "2026-12-14 21:00:00",
                  concurrentUserCount: 321,
                }
              : { status: "CLOSE", liveTitle: "테스트 방송", chatChannelId: "CH1", liveId: "L1" },
        }),
      };
    }
    if (url.includes("access-token")) {
      return { ok: true, json: async () => ({ code: 200, content: { accessToken: "token" } }) };
    }
    throw new Error(`뜻밖의 주소 ${url}`);
  };
}

function fakeChat() {
  const handlers = { open: null };
  const impl = (options) => {
    handlers.open = options;
    return { close: () => {}, send: () => {}, ready: () => true };
  };
  return { impl, handlers };
}

test("감시 루프가 센 칸으로 /live-stats 를 채운다", async () => {
  let clock = NOW - 60000;
  const store = createStore({ dir: tmpDir() });
  const chat = fakeChat();
  const collector = createCollector({
    store,
    config: { members: [tabi] },
    fetchImpl: liveFetch("OPEN"),
    openChatImpl: chat.impl,
    now: () => clock,
  });

  await collector.tick();
  for (let i = 0; i < 6; i += 1) {
    for (let j = 0; j < 5; j += 1) chat.handlers.open.onMessage([{ kind: "chat", msg: "ㅋㅋㅋ" }]);
    clock += 10000;
    collector.flushMember("tabi");
  }

  const stats = collector.liveStats();
  assert.equal(stats.monitored, 1);
  assert.equal(stats.liveCount, 1);
  const row = stats.members[0];
  assert.equal(row.member, "tabi");
  assert.equal(row.viewers, 321);
  assert.equal(row.chatPerMin, 30);
  assert.equal(row.laughShare, 1);
  assert.equal(row.windows, 6);
  assert.ok(row.fireIndex > 0);

  const filtered = stats.members.filter((m) => m.member === "nana");
  assert.equal(filtered.length, 0, "방송 중이 아닌 멤버는 빠진다");
});

test("아무도 방송 중이 아니면 빈 목록을 돌려준다", async () => {
  const store = createStore({ dir: tmpDir() });
  const collector = createCollector({
    store,
    config: { members: [tabi, nana] },
    fetchImpl: liveFetch("CLOSE"),
    openChatImpl: fakeChat().impl,
    now: () => NOW,
  });
  await collector.tick();

  const stats = collector.liveStats();
  assert.equal(stats.liveCount, 0);
  assert.deepEqual(stats.members, []);
  assert.equal(stats.monitored, 2);
  assert.equal(stats.updatedAt, new Date(NOW).toISOString());
});
