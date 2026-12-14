import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/store.js";
import { createCollector } from "../src/collector.js";

const tabi = { id: "tabi", name: "아라하시 타비", color: "#a9e5ff", channelId: "a6c4ddb09cdb160478996007bff35296" };

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-collector-"));
}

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
              : { status: "CLOSE", liveTitle: "테스트 방송", chatChannelId: "CH1", liveId: "L1", openDate: "2026-12-14 21:00:00" },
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

test("방송 중인 멤버에만 채팅을 붙이고, 터지면 피크를 남긴다", async () => {
  const store = createStore({ dir: tmpDir() });
  const chat = fakeChat();
  const collector = createCollector({
    store,
    config: { members: [tabi], fire: { cooldownMs: 1000 } },
    fetchImpl: liveFetch("OPEN"),
    openChatImpl: chat.impl,
  });

  await collector.tick();
  assert.equal(collector.status().live.length, 1);
  assert.equal(store.recent({ limit: 5 }).length, 1);

  // 1분(6칸) 조용히 지나간 뒤 채팅이 몰린다.
  for (let i = 0; i < 6; i += 1) collector.flushMember("tabi");
  for (let i = 0; i < 15; i += 1) {
    chat.handlers.open.onMessage([{ kind: "chat", msg: i % 2 ? "ㅋㅋㅋㅋ" : "뭐해?" }]);
  }
  const peak = collector.flushMember("tabi");
  assert.ok(peak, "폭증을 잡아야 한다");
  assert.equal(peak.count, 15);
  assert.equal(store.recent({ limit: 1 })[0].peaks.length, 1);
});

test("방송이 꺼지면 세션을 닫는다", async () => {
  const store = createStore({ dir: tmpDir() });
  const chat = fakeChat();
  const collector = createCollector({
    store,
    config: { members: [tabi] },
    fetchImpl: liveFetch("OPEN"),
    openChatImpl: chat.impl,
  });
  await collector.tick();
  const sessionId = store.recent({ limit: 1 })[0].id;

  collector.stop();
  const offline = createCollector({
    store,
    config: { members: [tabi] },
    fetchImpl: liveFetch("CLOSE"),
    openChatImpl: chat.impl,
  });
  await offline.tick();
  assert.equal(store.getSession(sessionId).ended, true);
});

test("채팅 토큰을 못 받으면 소켓을 열지 않는다", async () => {
  const store = createStore({ dir: tmpDir() });
  const chat = fakeChat();
  const fetchImpl = async (url) => {
    if (url.includes("/live-status")) return liveFetch("OPEN")(url);
    return { ok: true, json: async () => ({ code: 200, content: {} }) };
  };
  const collector = createCollector({ store, config: { members: [tabi] }, fetchImpl, openChatImpl: chat.impl });
  await collector.tick();
  assert.equal(collector.status().live.length, 0);
  assert.equal(chat.handlers.open, null);
  assert.equal(store.recent({ limit: 5 }).length, 0);
});

test("방송 상태를 못 보면 오류만 남기고 죽지 않는다", async () => {
  const store = createStore({ dir: tmpDir() });
  const collector = createCollector({
    store,
    config: { members: [tabi] },
    fetchImpl: async () => {
      throw new Error("네트워크 끊김");
    },
  });
  await collector.tick();
  const status = collector.status();
  assert.equal(status.members[0].error, "네트워크 끊김");
  assert.equal(status.live.length, 0);
});

/** 실시간 알림 시험대 — 시간을 직접 밀어 가며 10초 칸을 만든다. */
function realtimeHarness({ realtime = {}, wants = true } = {}) {
  const store = createStore({ dir: tmpDir() });
  const chat = fakeChat();
  const alerts = [];
  let clock = Date.parse("2026-12-14T21:05:00+09:00");
  const collector = createCollector({
    store,
    config: { members: [tabi], windowSec: 10, realtime },
    fetchImpl: liveFetch("OPEN"),
    openChatImpl: chat.impl,
    now: () => clock,
    wantsRealtime: () => wants,
    onRealtime: (event) => alerts.push(event),
  });
  const quiet = (windows = 1) => {
    for (let i = 0; i < windows; i += 1) {
      clock += 10 * 1000;
      collector.flushMember("tabi");
    }
  };
  const talk = (count) => {
    for (let i = 0; i < count; i += 1) {
      chat.handlers.open.onMessage([{ kind: "chat", msg: i % 2 ? "ㅋㅋㅋㅋ" : "뭐해?" }]);
    }
  };
  const burst = (count) => {
    talk(count);
    clock += 10 * 1000;
    return collector.flushMember("tabi");
  };
  return { store, collector, alerts, quiet, burst, now: () => clock };
}

test("생방 중 급등하면 실시간 알림을 한 번 보낸다", async () => {
  const h = realtimeHarness();
  await h.collector.tick();
  h.quiet(6);
  h.burst(40);
  assert.equal(h.alerts.length, 1);
  assert.equal(h.alerts[0].member.id, "tabi");
  assert.equal(h.alerts[0].summary.perMin, 40);
  assert.equal(h.alerts[0].summary.ratio, 6.7);
  const session = h.store.recent({ limit: 1 })[0];
  assert.equal(session.realtime.count, 1);
  assert.equal(h.store.stats().realtime, 1);
});

test("쿨타임 5분 안에 또 터져도 다시 보내지 않는다", async () => {
  const h = realtimeHarness();
  await h.collector.tick();
  h.quiet(6);
  h.burst(40);
  assert.equal(h.alerts.length, 1);

  h.quiet(6);
  h.burst(40);
  assert.equal(h.alerts.length, 1, "70초 뒤 급등은 쿨타임에 걸린다");

  h.quiet(6);
  h.burst(40);
  assert.equal(h.alerts.length, 1, "140초 뒤에도 그대로");

  h.quiet(16);
  h.burst(40);
  assert.equal(h.alerts.length, 2, "5분이 지나면 다시 알린다");
});

test("기준에 못 미치면 실시간 알림을 보내지 않는다", async () => {
  const lowRatio = realtimeHarness({ realtime: { ratio: 20 } });
  await lowRatio.collector.tick();
  lowRatio.quiet(6);
  lowRatio.burst(40);
  assert.equal(lowRatio.alerts.length, 0, "배수 미달");

  const lowVolume = realtimeHarness({ realtime: { minPerMin: 200 } });
  await lowVolume.collector.tick();
  lowVolume.quiet(6);
  lowVolume.burst(40);
  assert.equal(lowVolume.alerts.length, 0, "분당 기준 미달");

  const noGuild = realtimeHarness({ wants: false });
  await noGuild.collector.tick();
  noGuild.quiet(6);
  noGuild.burst(40);
  assert.equal(noGuild.alerts.length, 0, "구독한 서버가 없으면 들여다보지도 않는다");
  assert.equal(noGuild.store.stats().realtime, 0);
});
