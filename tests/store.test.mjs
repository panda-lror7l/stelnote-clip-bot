import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/store.js";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-"));
}

const member = { id: "tabi", name: "아라하시 타비", channelId: "a6c4ddb09cdb160478996007bff35296" };

test("길드 설정 저장·조회·삭제", () => {
  const store = createStore({ dir: tmpDir() });
  const saved = store.setGuild("123", { channelId: "999", members: "all", mode: "both" });
  assert.equal(saved.channelId, "999");
  assert.equal(store.guild("123").members, "all");
  assert.equal(store.guilds().length, 1);

  store.setGuild("123", { channelId: "999", members: ["tabi", "lize"], mode: "morning" });
  assert.deepEqual(store.guild("123").members, ["tabi", "lize"]);
  assert.equal(store.guild("123").mode, "morning");

  assert.equal(store.removeGuild("123"), true);
  assert.equal(store.guilds().length, 0);
});

test("채널이 비면 설정을 만들지 않는다", () => {
  const store = createStore({ dir: tmpDir() });
  assert.equal(store.setGuild("1", { channelId: "", members: "all" }), null);
  assert.equal(store.guilds().length, 0);
});

test("세션 하나에 피크는 5개까지만, 센 순서로", () => {
  const store = createStore({ dir: tmpDir() });
  const session = store.startSession({ member, live: { liveId: "L1", title: "방송", openAt: 1_000_000 }, at: 1_000_000 });
  const offsets = [12, 40, 25, 60, 8, 33];
  offsets.forEach((offset, index) => {
    store.addPeak(session.id, {
      at: 1_000_000 + offset * 1000,
      count: offset,
      ratio: 3,
      perMin: offset * 6,
      reason: `채팅 ${offset}건`,
      score: offset,
    });
    assert.equal(store.getSession(session.id).peaks.length <= 5, true, `피크 ${index}`);
  });
  const peaks = store.getSession(session.id).peaks;
  assert.equal(peaks.length, 5);
  assert.deepEqual(
    peaks.map((p) => p.offsetSec),
    [60, 40, 33, 25, 12]
  );
});

test("같은 liveId 로 다시 붙으면 세션을 새로 만들지 않는다", () => {
  const store = createStore({ dir: tmpDir() });
  const live = { liveId: "L1", title: "방송", openAt: 1_000_000 };
  const first = store.startSession({ member, live, at: 1_000_000 });
  const second = store.startSession({ member, live, at: 1_200_000 });
  assert.equal(first.id, second.id);
  assert.equal(store.recent({ limit: 10 }).length, 1);
});

test("세션을 닫으면 다시보기 대상이 된다", () => {
  const store = createStore({ dir: tmpDir(), now: () => 1_000_000 });
  const session = store.startSession({ member, live: { liveId: "L1", openAt: 900_000 }, at: 900_000 });
  store.endSession(session.id, 950_000);

  assert.equal(store.pendingBackfill({ minAgeMs: 0 }).length, 1);
  store.markTried(session.id);
  assert.equal(store.pendingBackfill({ minAgeMs: 0, retryMs: 60_000 }).length, 0);
  store.setVideo(session.id, 16540256);
  assert.equal(store.pendingBackfill({ minAgeMs: 0 }).length, 0);
});

test("아침 요약 대상은 그 길드에 아직 안 보낸 것만", () => {
  const store = createStore({ dir: tmpDir() });
  const session = store.startSession({ member, live: { liveId: "L1", openAt: 900_000 }, at: 900_000 });
  store.endSession(session.id, 950_000);
  store.setVideo(session.id, 111);

  assert.equal(store.digestTargets("g1", { fromMs: 800_000, toMs: 1_000_000 }).length, 1);
  store.markDigested(session.id, "g1");
  assert.equal(store.digestTargets("g1", { fromMs: 800_000, toMs: 1_000_000 }).length, 0);
  assert.equal(store.digestTargets("g2", { fromMs: 800_000, toMs: 1_000_000 }).length, 1);
});

test("재시작해도 설정과 세션이 남는다", () => {
  const dir = tmpDir();
  const first = createStore({ dir });
  const session = first.startSession({ member, live: { liveId: "L1", openAt: 900_000 }, at: 900_000 });
  first.addPeak(session.id, { at: 930_000, count: 12, ratio: 4, score: 12, reason: "채팅 12건" });
  first.setGuild("77", { channelId: "88", members: ["tabi"], mode: "instant" });
  first.flush({ force: true });

  const second = createStore({ dir });
  assert.equal(second.guild("77").channelId, "88");
  assert.deepEqual(second.guild("77").members, ["tabi"]);
  const restored = second.recent({ limit: 5 })[0];
  assert.equal(restored.liveId, "L1");
  assert.equal(restored.peaks.length, 1);
  assert.equal(restored.peaks[0].offsetSec, 30);
});

test("깨진 파일이 있어도 빈 저장소로 시작한다", () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "sessions.json"), "{broken");
  const store = createStore({ dir });
  assert.equal(store.recent({ limit: 5 }).length, 0);
  assert.equal(store.stats().sessions, 0);
});

test("실시간 알림 시각을 세션에 적고, 모르는 알림 방식은 기본값으로", () => {
  const dir = tmpDir();
  const store = createStore({ dir, now: () => 2_000_000 });
  const session = store.startSession({ member, live: { liveId: "L1", openAt: 900_000 }, at: 900_000 });
  assert.deepEqual(session.realtime, { lastAt: 0, count: 0 });

  store.markRealtime(session.id, 1_500_000);
  store.markRealtime(session.id, 1_800_000);
  const marked = store.getSession(session.id);
  assert.deepEqual(marked.realtime, { lastAt: 1_800_000, count: 2 });
  assert.equal(store.stats().realtime, 2);

  store.setGuild("5", { channelId: "55", members: "all", mode: "이상한값" });
  assert.equal(store.guild("5").mode, "realtime_and_instant");
  store.setGuild("6", { channelId: "66", members: "all", mode: "realtime" });
  assert.equal(store.guild("6").mode, "realtime");

  store.flush({ force: true });
  const again = createStore({ dir });
  assert.deepEqual(again.getSession(session.id).realtime, { lastAt: 1_800_000, count: 2 });
});
