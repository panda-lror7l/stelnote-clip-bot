import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/store.js";
import { createCollector } from "../src/collector.js";
import { buildSessionPayload, buildRealtimePayload } from "../src/notify.js";

const tabi = { id: "tabi", name: "아라하시 타비", color: "#a9e5ff", channelId: "a6c4ddb09cdb160478996007bff35296" };

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-collector-"));
}

/** "2026-12-14 21:00:00" (KST) — 치지직 openDate 형식. */
function kstText(ms) {
  const d = new Date(Number(ms) + 9 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(
    d.getUTCHours()
  )}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

// 방송은 30분 전에 켜진 것으로 둔다 — 실제 시계를 쓰는 시험에서는 워밍업(10분)이 지난 상태.
function liveFetch(status = "OPEN", { openAt } = {}) {
  return async (url) => {
    const openDate = kstText(openAt || Date.now() - 30 * 60 * 1000);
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
                  openDate,
                  concurrentUserCount: 321,
                }
              : { status: "CLOSE", liveTitle: "테스트 방송", chatChannelId: "CH1", liveId: "L1", openDate },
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
function realtimeHarness({
  realtime = {},
  fire = {},
  config = {},
  wants = true,
  levels = null,
  openAt = Date.parse("2026-12-14T20:50:00+09:00"),
  startAt = Date.parse("2026-12-14T21:05:00+09:00"),
} = {}) {
  const store = createStore({ dir: tmpDir() });
  const chat = fakeChat();
  const alerts = [];
  let clock = startAt;
  const collector = createCollector({
    store,
    config: { members: [tabi], windowSec: 10, realtime, fire, ...config },
    fetchImpl: liveFetch("OPEN", { openAt }),
    openChatImpl: chat.impl,
    now: () => clock,
    wantsRealtime: () => wants,
    realtimeLevels: levels ? () => levels : null,
    onRealtime: (event) => alerts.push(event),
  });
  const quiet = (windows = 1) => {
    for (let i = 0; i < windows; i += 1) {
      clock += 10 * 1000;
      collector.flushMember("tabi");
    }
  };
  /** 시간만 건너뛴다(칸을 만들지 않고 대기). */
  const skip = (seconds) => {
    clock += Number(seconds) * 1000;
  };
  /** 방송 시작(startAt) 기준 몇 초인지로 시계를 맞춘다. */
  const seek = (seconds) => {
    clock = startAt + Number(seconds) * 1000;
  };
  const talk = (count) => {
    for (let i = 0; i < count; i += 1) {
      chat.handlers.open.onMessage([{ kind: "chat", msg: i % 2 ? "ㅋㅋㅋㅋ" : "뭐해?" }]);
    }
  };
  /** 같은 문구만 여러 건 보낸다(? 만·ㅋㅋ 없이 세는 시험용). */
  const say = (msg, count = 1) => {
    for (let i = 0; i < count; i += 1) chat.handlers.open.onMessage([{ kind: "chat", msg }]);
  };
  /** 한 칸을 채우고 그 칸을 닫는다. */
  const step = (fill) => {
    if (typeof fill === "function") fill();
    clock += 10 * 1000;
    return collector.flushMember("tabi");
  };
  const burst = (count) => {
    talk(count);
    clock += 10 * 1000;
    return collector.flushMember("tabi");
  };
  return { store, collector, alerts, quiet, skip, seek, burst, say, step, now: () => clock };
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
  // 세 갈래(급등·? 몰림·활발) 모두 기준을 올려 두면 40건 폭증도 조용하다.
  const lowRatio = realtimeHarness({ realtime: { ratio: 20, questionRatio: 20, activeRatio: 20 } });
  await lowRatio.collector.tick();
  lowRatio.quiet(6);
  lowRatio.burst(40);
  assert.equal(lowRatio.alerts.length, 0, "배수 미달");

  const lowVolume = realtimeHarness({
    realtime: { minPerMin: 200, questionMinPerMin: 200, activeMinPerMin: 200 },
  });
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

test("방송 시작 10분 워밍업 — 48초·9분58초 폭증은 알림도 클립도 아니다", async () => {
  const start = Date.parse("2026-12-14T21:00:00+09:00");
  const h = realtimeHarness({ openAt: start, startAt: start });
  await h.collector.tick();
  const sessionId = h.store.recent({ limit: 1 })[0].id;

  // 방송 48초 — 켜자마자 오프닝 인사로 채팅이 몰린다(실제로 알림이 울렸던 자리).
  h.quiet(4);
  h.seek(38);
  assert.equal(h.burst(40), null, "48초 폭증은 클립 후보가 아니다");
  assert.equal(h.alerts.length, 0, "48초 폭증은 실시간 알림도 아니다");

  // 9분 58초 — 아직 워밍업.
  h.seek(588);
  assert.equal(h.burst(40), null, "9분 58초 폭증도 후보가 아니다");
  assert.equal(h.alerts.length, 0, "9분 58초 폭증도 알림이 아니다");
  assert.equal(h.store.getSession(sessionId).peaks.length, 0);
  assert.equal(h.store.stats().realtime, 0);

  // 10분(600초)을 넘기고 평소 기준선을 6칸(60초) 채운 다음 폭증은 잡는다.
  h.quiet(6);
  const peak = h.burst(40);
  assert.ok(peak, "10분이 지나면 클립 후보로 잡는다");
  assert.equal(h.alerts.length, 1, "10분이 지나면 실시간 알림도 보낸다");
  const session = h.store.getSession(sessionId);
  assert.equal(session.peaks.length, 1);
  assert.equal(session.peaks[0].offsetSec, 668, "저장된 피크는 방송 시작 후 668초 지점");
  assert.ok(session.peaks[0].offsetSec >= 600);
});

test("워밍업은 WARMUP_MS 로 끄거나 늘릴 수 있다", async () => {
  const start = Date.parse("2026-12-14T21:00:00+09:00");

  // 0 이면 예전처럼 방송 초반에도 알린다.
  const off = realtimeHarness({
    openAt: start,
    startAt: start,
    realtime: { warmupMs: 0 },
    fire: { warmupMs: 0 },
  });
  await off.collector.tick();
  off.quiet(6);
  off.burst(40);
  assert.equal(off.alerts.length, 1, "워밍업을 끄면 방송 초반에도 알린다");

  // 30분으로 늘리면 15분 지점은 아직 워밍업이다.
  const longer = realtimeHarness({
    openAt: start,
    startAt: start,
    realtime: { warmupMs: 1800000 },
    fire: { warmupMs: 1800000 },
  });
  await longer.collector.tick();
  longer.quiet(6);
  longer.seek(900 - 10);
  longer.quiet(2);
  longer.burst(40);
  assert.equal(longer.alerts.length, 0, "30분으로 늘리면 15분 지점은 아직 워밍업");
});

test("다시 붙을 때 방송 시작 10분 안쪽에 찍힌 예전 피크를 걷어낸다", async () => {
  const store = createStore({ dir: tmpDir() });
  const openAt = Date.parse("2026-12-14T21:00:00+09:00");
  const start = openAt + 40 * 60 * 1000; // 방송 40분째에 붙는다
  const session = store.startSession({ member: tabi, live: { liveId: "L1", title: "테스트 방송", openAt }, at: start });
  store.addPeak(session.id, { at: openAt + 48 * 1000, count: 52, ratio: 9, perMin: 54, reason: "채팅 9.0배", score: 52 });
  store.addPeak(session.id, { at: openAt + 25 * 60 * 1000, count: 30, ratio: 4, perMin: 180, reason: "채팅 4.0배", score: 30 });

  const chat = fakeChat();
  const collector = createCollector({
    store,
    config: { members: [tabi] },
    fetchImpl: liveFetch("OPEN", { openAt }),
    openChatImpl: chat.impl,
    now: () => start,
  });
  await collector.tick();
  const peaks = store.getSession(session.id).peaks;
  assert.equal(peaks.length, 1, "방송 48초 피크만 걷어낸다");
  assert.equal(peaks[0].offsetSec, 25 * 60);
});

test("초단기 방송(10분이 안 됨)은 클립 후보가 비고, 방종 요약은 문구로 채운다", async () => {
  const start = Date.parse("2026-12-14T21:00:00+09:00");
  const h = realtimeHarness({ openAt: start, startAt: start });
  await h.collector.tick();
  const sessionId = h.store.recent({ limit: 1 })[0].id;

  h.quiet(4);
  assert.equal(h.burst(40), null);
  h.seek(180);
  assert.equal(h.burst(40), null);
  h.seek(300);
  assert.equal(h.burst(40), null);

  const closed = h.store.endSession(sessionId, h.now());
  assert.equal(closed.peaks.length, 0, "10분을 넘긴 구간이 없으면 후보가 없다");
  h.store.setVideo(sessionId, 16540256);
  const payload = buildSessionPayload(tabi, h.store.getSession(sessionId));
  assert.match(payload.embeds[0].description, /찾지 못했어요/);
  assert.equal(payload.allowed_mentions.parse.length, 0);
});

test("ㅋㅋ 없이 ? 만 몰려도 실시간 알림이 간다 — '? 몰림' 문구로", async () => {
  const h = realtimeHarness();
  await h.collector.tick();
  // 3분 동안 10초에 3건씩 — 평소 분당 18건. 이 정도는 조용하다.
  for (let i = 0; i < 18; i += 1) h.step(() => h.say("ㅇㅇ", 3));
  assert.equal(h.alerts.length, 0, "평소엔 조용하다");

  // 한 칸에 18건이 전부 '?' — 60초로 보면 분당 33건·평소의 1.8배라 급등(2.2배)은 아니지만 ? 몰림이다.
  h.step(() => h.say("뭐해?", 18));
  assert.equal(h.alerts.length, 1);
  assert.equal(h.alerts[0].summary.trigger, "question");
  assert.equal(h.alerts[0].summary.questionShare, 0.55);
  assert.equal(h.alerts[0].summary.perMin, 33);
  const payload = buildRealtimePayload(tabi, h.alerts[0]);
  assert.match(payload.embeds[0].description, /\? 반응이 몰렸어요/);
  assert.match(payload.embeds[0].description, /\? 반응 55%/);
});

test("ㅋㅋ·? 없이 채팅창이 아주 활발해도 알린다 — '활발' 문구로", async () => {
  const h = realtimeHarness({ realtime: { cooldownMs: 1000 } });
  await h.collector.tick();
  // 평소처럼 분당 60건(10초에 10건)이 꾸준히 흐르는 방. 붙은 직후 몇 칸은 평소값이 없어 급등으로 먼저 울린다.
  for (let i = 0; i < 18; i += 1) h.step(() => h.say("ㅇㅇ", 10));
  assert.equal(
    h.alerts.some((a) => a.summary.trigger === "active"),
    false,
    "꾸준히 활발하기만 하면 알리지 않는다"
  );

  // 분당 100건(평소의 1.7배) — 배수는 2.2배 밑이고 ? 도 0%지만 활발 기준(분당 80·1.5배)은 넘는다.
  h.step(() => h.say("ㅇㅇ", 50));
  const active = h.alerts.filter((a) => a.summary.trigger === "active");
  assert.equal(active.length, 1);
  assert.equal(active[0].summary.perMin, 100);
  const payload = buildRealtimePayload(tabi, active[0]);
  assert.match(payload.embeds[0].description, /지금 채팅창이 아주 활발해요/);
  assert.equal(payload.embeds[0].description.includes("ㅋㅋ"), false, "ㅋㅋ 0%는 찍지 않는다");
});

test("민감도별 기준 — 민감 서버는 1.6배·분당 20건에 울고 보통·조용은 조용하다", async () => {
  const run = async (levels) => {
    const h = realtimeHarness({ levels });
    await h.collector.tick();
    // 평소 분당 12건(10초에 2건)을 3분간.
    for (let i = 0; i < 18; i += 1) h.step(() => h.say("ㅇㅇ", 2));
    // 마지막 칸에 12건 → 최근 1분 22건(평소의 1.8배). 보통(2.2배·30건)에는 못 미친다.
    h.step(() => h.say("ㅇㅇ", 12));
    return h;
  };
  const sensitive = await run(["sensitive"]);
  assert.equal(sensitive.alerts.length, 1);
  assert.equal(sensitive.alerts[0].sensitivity, "sensitive");
  assert.equal(sensitive.alerts[0].summary.perMin, 22);
  assert.equal(sensitive.alerts[0].summary.ratio, 1.8);

  const normal = await run(["normal"]);
  assert.equal(normal.alerts.length, 0, "보통 기준에는 못 미친다");
  const quiet = await run(["quiet"]);
  assert.equal(quiet.alerts.length, 0, "조용 기준에는 한참 못 미친다");
});

test("조용(레전드만) — 3.5배·분당 50건을 넘어야 울린다", async () => {
  const burst = async (levels) => {
    const h = realtimeHarness({ levels, fire: { cooldownMs: 0 } });
    await h.collector.tick();
    for (let i = 0; i < 18; i += 1) h.step(() => h.say("ㅇㅇ", 2));
    // 10초에 26건 → 최근 1분 36건(평소의 3.0배) — 조용 기준(50건·3.5배)에는 못 미친다.
    h.step(() => h.say("ㅇㅇ", 26));
    return h;
  };
  const below = await burst(["quiet"]);
  assert.equal(below.alerts.length, 0, "3.0배·36건은 조용 기준 미달");

  const h = realtimeHarness({ levels: ["quiet"], fire: { cooldownMs: 0 } });
  await h.collector.tick();
  for (let i = 0; i < 18; i += 1) h.step(() => h.say("ㅇㅇ", 2));
  // 10초에 40건 → 최근 1분 50건(평소의 4.2배) — 조용 기준을 넘는다.
  h.step(() => h.say("ㅇㅇ", 40));
  assert.equal(h.alerts.length, 1);
  assert.equal(h.alerts[0].sensitivity, "quiet");
  assert.equal(h.alerts[0].summary.trigger, "spike");
});

test("인기 단어 — 최근 채팅에서 불용어를 뺀 상위 3개를 알림과 피크에 싣는다", async () => {
  const h = realtimeHarness({ levels: ["normal"], fire: { cooldownMs: 1000 } });
  await h.collector.tick();
  for (let i = 0; i < 12; i += 1) h.step(() => h.say("ㅇㅇ", 2));
  const peak = h.step(() => {
    h.say("레전드", 6);
    h.say("미쳤다", 4);
    h.say("노래를", 3);
    h.say("진짜", 5);
    h.say("ㅋㅋㅋ", 8);
    h.say("?", 4);
  });
  assert.ok(peak, "폭증 피크를 잡는다");
  assert.equal(h.alerts.length, 1);
  assert.deepEqual(h.alerts[0].summary.keywords, ["레전드", "미쳤다", "노래"]);

  const session = h.store.recent({ limit: 1 })[0];
  assert.deepEqual(session.peaks[0].keywords, ["레전드", "미쳤다", "노래"]);

  const payload = buildRealtimePayload(tabi, h.alerts[0]);
  assert.match(payload.embeds[0].description, /💬 주요 반응 · 레전드 · 미쳤다 · 노래/);
});

test("방송 전체 화력 흐름을 1분 칸으로 기록해 방종 요약에 스파크라인으로 넣는다", async () => {
  const h = realtimeHarness({ wants: false });
  await h.collector.tick();
  for (let i = 0; i < 12; i += 1) h.step(() => h.say("ㅇㅇ", i < 6 ? 1 : 4));
  const session = h.store.recent({ limit: 1 })[0];
  assert.ok(Array.isArray(session.flow) && session.flow.length > 0, "flow 가 쌓인다");
  assert.ok(session.flow.some((n) => n > 0));

  const payload = buildSessionPayload(tabi, { ...session, videoNo: 16540256 });
  assert.match(payload.embeds[0].description, /📈 채팅 흐름/);
  assert.match(payload.embeds[0].description, /[▁▂▃▄▅▆▇█]{2,}/);
});
