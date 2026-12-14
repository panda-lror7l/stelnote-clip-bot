import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/store.js";
import { checkRealtime, realtimeRatio, REALTIME_DEFAULTS } from "../src/realtime.js";
import { buildRealtimeEmbed, buildRealtimePayload, notifyRealtime } from "../src/notify.js";
import { MODE_CHOICES, modeSendsDigest, modeSendsRealtime, modeSendsSession, normalizeMode } from "../src/modes.js";

const tabi = { id: "tabi", name: "아라하시 타비", color: "#a9e5ff", channelId: "a6c4ddb09cdb160478996007bff35296" };

const session = {
  id: "tabi:L1",
  memberId: "tabi",
  title: "테스트 방송",
  openAt: Date.parse("2026-12-14T21:00:00+09:00"),
};

function summary(over = {}) {
  return {
    chatPerMin: 84,
    baselinePerMin: 20,
    ratio: 4.2,
    laughShare: 0.62,
    donations: 1,
    sampleSec: 60,
    windows: 6,
    ...over,
  };
}

test("평소가 조용해도 갑자기 몰리면 배수를 잡는다", () => {
  const quiet = realtimeRatio({ chatPerMin: 90, baselinePerMin: 0 }, { windowSec: 10 });
  assert.equal(quiet.baseline, 6, "평소값은 최소 한 칸(분당 6)");
  assert.equal(quiet.ratio, 15);
  const steady = realtimeRatio({ chatPerMin: 60, baselinePerMin: 60 }, { windowSec: 10 });
  assert.equal(steady.ratio, 1);
});

test("실시간 판단 — 배수·분당 기준·쿨타임", () => {
  const now = 1_000_000;

  const hit = checkRealtime(summary(), { now });
  assert.ok(hit);
  assert.equal(hit.perMin, 84);
  assert.equal(hit.ratio, 4.2);
  assert.equal(hit.trigger, "spike");

  assert.equal(checkRealtime(summary({ chatPerMin: 28 }), { now }), null, "분당 기준 미달");
  assert.equal(checkRealtime(summary({ windows: 2 }), { now }), null, "붙은 직후 3칸 전에는 판단하지 않는다");
  assert.equal(checkRealtime(summary({ chatPerMin: 60, baselinePerMin: 40 }), { now }), null, "배수 미달");
  assert.equal(
    checkRealtime(summary(), { now, lastAt: now - 4 * 60 * 1000 }),
    null,
    "쿨타임 5분 안이면 보내지 않는다"
  );
  assert.ok(
    checkRealtime(summary(), { now, lastAt: now - 5 * 60 * 1000 - 1 }),
    "쿨타임이 지나면 다시 보낸다"
  );
  assert.equal(
    checkRealtime(summary({ chatPerMin: 500 }), {
      now,
      config: { minPerMin: 600, questionMinPerMin: 600, activeMinPerMin: 600 },
    }),
    null,
    "환경설정으로 세 갈래의 분당 기준을 모두 올릴 수 있다"
  );
  assert.equal(REALTIME_DEFAULTS.cooldownMs, 300000);
});

test("ㅋㅋ가 아니어도 ? 가 몰리면 알린다 — 평소의 1.8배·분당 24건", () => {
  const now = 2_000_000;
  // 1.8배라 급등(2.2배)은 아니지만 ? 비율 30%·분당 27건.
  const hit = checkRealtime(summary({ chatPerMin: 27, baselinePerMin: 15, laughShare: 0.04, questionShare: 0.3 }), { now });
  assert.ok(hit, "? 몰림은 잡는다");
  assert.equal(hit.trigger, "question");
  assert.equal(hit.questionShare, 0.3);
  assert.equal(hit.perMin, 27);
  assert.equal(hit.ratio, 1.8);

  // ? 비율이 기준(25%)보다 낮으면 같은 숫자라도 알리지 않는다.
  assert.equal(
    checkRealtime(summary({ chatPerMin: 27, baselinePerMin: 15, laughShare: 0.04, questionShare: 0.2 }), { now }),
    null,
    "? 비율 20%는 기준 미달"
  );
  // 분당 24건 밑이면 ? 가 절반이어도 알리지 않는다.
  assert.equal(
    checkRealtime(summary({ chatPerMin: 18, baselinePerMin: 8, questionShare: 0.5 }), { now }),
    null,
    "분당 18건은 너무 적다"
  );
  // ? 몰림도 5분 쿨타임을 지킨다.
  assert.equal(
    checkRealtime(summary({ chatPerMin: 27, baselinePerMin: 15, questionShare: 0.3 }), { now, lastAt: now - 60 * 1000 }),
    null,
    "쿨타임 안이면 ? 몰림도 보내지 않는다"
  );
});

test("채팅창 자체가 아주 활발하면(분당 80건·평소의 1.5배) 알린다", () => {
  const now = 3_000_000;
  const hit = checkRealtime(summary({ chatPerMin: 96, baselinePerMin: 60, laughShare: 0.08, questionShare: 0.05 }), { now });
  assert.ok(hit);
  assert.equal(hit.trigger, "active");
  assert.equal(hit.perMin, 96);
  assert.equal(hit.ratio, 1.6);

  // 분당 80건 밑이면 배수가 1.7배여도 활발로 보지 않는다.
  assert.equal(
    checkRealtime(summary({ chatPerMin: 70, baselinePerMin: 40, questionShare: 0 }), { now }),
    null,
    "분당 70건은 아직 활발 기준 미달"
  );
});

test("급등 기준을 2.8배에서 2.2배로 풀었다 — 예전엔 놓치던 2.4배도 잡는다", () => {
  const now = 4_000_000;
  assert.equal(REALTIME_DEFAULTS.ratio, 2.2);
  assert.equal(REALTIME_DEFAULTS.minPerMin, 30);
  assert.equal(REALTIME_DEFAULTS.questionShare, 0.25);
  assert.equal(REALTIME_DEFAULTS.questionMinPerMin, 24);
  assert.equal(REALTIME_DEFAULTS.questionRatio, 1.8);
  assert.equal(REALTIME_DEFAULTS.activeMinPerMin, 80);
  assert.equal(REALTIME_DEFAULTS.activeRatio, 1.5);

  const hit = checkRealtime(summary({ chatPerMin: 60, baselinePerMin: 25, questionShare: 0 }), { now });
  assert.ok(hit, "2.4배·분당 60건은 이제 알린다");
  assert.equal(hit.trigger, "spike");
  assert.equal(
    checkRealtime(summary({ chatPerMin: 60, baselinePerMin: 25, questionShare: 0 }), { now, config: { ratio: 2.8 } }),
    null,
    "예전 기준(2.8배)을 넣으면 다시 조용해진다"
  );
});

test("실시간 임베드 — 멤버 색과 생방송 주소, 지금 숫자", () => {
  const embed = buildRealtimeEmbed(tabi, { session, summary: summary(), now: session.openAt + 72 * 60 * 1000 });
  assert.equal(embed.author.name, "아라하시 타비 · 지금 하이라이트");
  assert.equal(embed.title, "테스트 방송");
  assert.equal(embed.url, "https://chzzk.naver.com/live/a6c4ddb09cdb160478996007bff35296");
  assert.equal(embed.color, 0xa9e5ff);
  assert.match(embed.description, /지금 채팅이 확 터졌어요/);
  assert.match(embed.description, /4\.2배/);
  assert.match(embed.description, /분당 84건/);
  assert.match(embed.description, /ㅋㅋ 62%/);
  assert.match(embed.description, /후원 1건/);
  assert.match(embed.description, /방송 시작 후 1시간 12분/);
  assert.match(embed.footer.text, /비공식 팬 도구 · 실시간 화력 감지/);
});

test("실시간 임베드 — ㅋㅋ가 적으면 ㅋㅋ 줄은 빼고, ? 몰림은 문구를 바꾼다", () => {
  const quiet = buildRealtimeEmbed(tabi, {
    session,
    summary: summary({ laughShare: 0.08, trigger: "spike", questionShare: 0 }),
    now: session.openAt + 600000,
  });
  assert.equal(quiet.description.includes("ㅋㅋ"), false, "ㅋㅋ 8%짜리 알림에 ㅋㅋ 줄을 붙이지 않는다");
  assert.equal(quiet.description.includes("? 반응"), false);
  const lines = quiet.description.split("\n");
  assert.equal(lines[0], "**지금 채팅이 확 터졌어요.**");
  assert.equal(lines[1], "· 평소의 4.2배 · 분당 84건");
  assert.equal(lines[2], "· 후원 1건", "후원만 있으면 후원만 적는다");

  const question = buildRealtimeEmbed(tabi, {
    session,
    summary: summary({ laughShare: 0.1, questionShare: 0.31, trigger: "question", perMin: 27, ratio: 1.8 }),
    now: session.openAt + 600000,
  });
  assert.match(question.description, /지금 채팅창에 \? 반응이 몰렸어요/);
  assert.match(question.description, /\? 반응 31%/);
  assert.equal(question.description.includes("ㅋㅋ"), false);

  const active = buildRealtimeEmbed(tabi, {
    session,
    summary: summary({ laughShare: 0.1, questionShare: 0.05, trigger: "active", perMin: 96, ratio: 1.6 }),
    now: session.openAt + 600000,
  });
  assert.match(active.description, /지금 채팅창이 아주 활발해요/);
  assert.match(active.description, /분당 96건/);
});

test("실시간 본문 — 멘션 알림 없음", () => {
  const payload = buildRealtimePayload(tabi, { session, summary: summary(), now: session.openAt });
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.equal(payload.embeds.length, 1);
});

test("알림 방식 — 무엇을 보내는지", () => {
  assert.equal(modeSendsRealtime("realtime"), true);
  assert.equal(modeSendsRealtime("realtime_and_instant"), true);
  assert.equal(modeSendsSession("realtime_and_instant"), true);
  assert.equal(modeSendsSession("realtime"), false, "실시간만 고르면 방종 요약은 없다");
  assert.equal(modeSendsDigest("both"), true);
  assert.equal(modeSendsDigest("realtime_and_instant"), false);
  assert.equal(normalizeMode("이상한값"), "realtime_and_instant");
  assert.equal(MODE_CHOICES.length, 5);
  assert.equal(new Set(MODE_CHOICES.map((c) => c.value)).size, 5);
});

test("구독한 서버에만 실시간 알림을 보낸다", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-realtime-"));
  const store = createStore({ dir });
  store.setGuild("1", { channelId: "111", members: "all", mode: "realtime_and_instant" });
  store.setGuild("2", { channelId: "222", members: "all", mode: "instant" });
  store.setGuild("3", { channelId: "333", members: ["nana"], mode: "realtime" });

  const sent = [];
  const client = {
    channels: {
      cache: new Map([
        ["111", { send: async (payload) => sent.push({ channel: "111", payload }) }],
        ["222", { send: async (payload) => sent.push({ channel: "222", payload }) }],
        ["333", { send: async (payload) => sent.push({ channel: "333", payload }) }],
      ]),
    },
  };

  const count = await notifyRealtime({
    client,
    store,
    event: { member: tabi, session, summary: summary(), now: session.openAt + 600000 },
  });
  assert.equal(count, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].channel, "111");
  assert.equal(sent[0].payload.embeds[0].color, 0xa9e5ff);
});

test("방송 시작 10분 안에는 실시간 알림을 보내지 않는다", () => {
  const now = Date.parse("2026-12-14T21:00:48+09:00");
  const startedAt = Date.parse("2026-12-14T21:00:00+09:00");
  assert.equal(REALTIME_DEFAULTS.warmupMs, 600000);

  // 켠 지 48초 — 평소의 9배·분당 54건이어도 알리지 않는다(실제로 울렸던 자리).
  assert.equal(
    checkRealtime(summary({ chatPerMin: 54, baselinePerMin: 6, ratio: 9, windows: 6 }), { now, startedAt }),
    null,
    "48초 폭증은 알림이 아니다"
  );

  // 9분 59초도 그대로.
  assert.equal(
    checkRealtime(summary(), { now: startedAt + 599 * 1000, startedAt }),
    null,
    "599초 폭증도 알림이 아니다"
  );

  // 10분(600초)·경과 초를 직접 줘도 같다.
  assert.equal(checkRealtime(summary(), { now: startedAt + 600 * 1000, elapsedSec: 599 }), null);
  assert.ok(checkRealtime(summary(), { now: startedAt + 600 * 1000, startedAt }), "600초부터는 알린다");
  assert.ok(checkRealtime(summary(), { now: startedAt + 600 * 1000, elapsedSec: 600 }));

  // 방송 시작 시각을 모르면 예전처럼 숫자만 본다.
  assert.ok(checkRealtime(summary(), { now }));
});

test("실시간 워밍업은 REALTIME_WARMUP_MS 로 바꾼다", () => {
  const startedAt = Date.parse("2026-12-14T21:00:00+09:00");
  const now = startedAt + 5 * 60 * 1000;
  assert.equal(checkRealtime(summary(), { now, startedAt }), null, "기본 10분");
  assert.ok(checkRealtime(summary(), { now, startedAt, config: { warmupMs: 0 } }), "끄면 바로 알린다");
  assert.ok(checkRealtime(summary(), { now, startedAt, config: { warmupMs: 3 * 60 * 1000 } }), "3분으로 줄인다");
  const late = startedAt + 12 * 60 * 1000;
  assert.equal(checkRealtime(summary(), { now: late, startedAt, config: { warmupMs: 15 * 60 * 1000 } }), null);
  assert.equal(checkRealtime(summary(), { now: late, startedAt }).elapsedSec, 720, "경과 초를 함께 돌려준다");
});
