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
    checkRealtime(summary({ chatPerMin: 500 }), { now, config: { minPerMin: 600 } }),
    null,
    "환경설정으로 분당 기준을 올릴 수 있다"
  );
  assert.equal(REALTIME_DEFAULTS.cooldownMs, 300000);
});

test("실시간 임베드 — 멤버 색과 생방송 주소, 지금 숫자", () => {
  const embed = buildRealtimeEmbed(tabi, { session, summary: summary(), now: session.openAt + 72 * 60 * 1000 });
  assert.equal(embed.author.name, "아라하시 타비 · 지금 하이라이트");
  assert.equal(embed.title, "테스트 방송");
  assert.equal(embed.url, "https://chzzk.naver.com/live/a6c4ddb09cdb160478996007bff35296");
  assert.equal(embed.color, 0xa9e5ff);
  assert.match(embed.description, /4\.2배/);
  assert.match(embed.description, /분당 84건/);
  assert.match(embed.description, /ㅋㅋ 62%/);
  assert.match(embed.description, /후원 1건/);
  assert.match(embed.description, /방송 시작 후 1시간 12분/);
  assert.match(embed.footer.text, /비공식 팬 도구 · 실시간 화력 감지/);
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
