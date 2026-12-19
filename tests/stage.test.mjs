import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/store.js";
import { createCollector } from "../src/collector.js";
import {
  matchStageMentions,
  createStageDetector,
  STAGE_DEFAULTS,
} from "../src/stage.js";
import { inConcertWindow, OFFICIAL_MEMBER } from "../src/concert.js";
import { findMember, MEMBERS } from "../src/members.js";
import { buildStageEmbed, buildHighlightEmbed, buildRealtimeEmbed, notifyStage } from "../src/notify.js";
import { buildTimelineText } from "../src/timeline.js";

const tabi = { id: "tabi", name: "아라하시 타비", color: "#a9e5ff", channelId: "a6c4ddb09cdb160478996007bff35296" };
const KST = (text) => Date.parse(`${text}+09:00`);

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-stage-"));
}

function kstText(ms) {
  const d = new Date(Number(ms) + 9 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(
    d.getUTCHours()
  )}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function fakeChat() {
  const handlers = { open: null };
  const impl = (options) => {
    handlers.open = options;
    return { close: () => {}, send: () => {}, ready: () => true };
  };
  return { impl, handlers };
}

function liveFetch({ now, calls = [] }) {
  const openAt = now - 30 * 60 * 1000;
  return async (url) => {
    calls.push(String(url));
    if (String(url).includes(`${OFFICIAL_MEMBER.channelId}/live-status`)) {
      return {
        ok: true,
        json: async () => ({
          code: 200,
          content: {
            status: "OPEN",
            liveTitle: "STELLIVE : OUR LITTLE CHRISTMAS",
            chatChannelId: "OFFICIAL_CHAT",
            liveId: "L-OFFICIAL",
            openDate: kstText(openAt),
            concurrentUserCount: 30000,
          },
        }),
      };
    }
    if (String(url).includes("/live-status")) {
      return { ok: true, json: async () => ({ code: 200, content: { status: "CLOSE" } }) };
    }
    if (String(url).includes("access-token")) {
      return { ok: true, json: async () => ({ code: 200, content: { accessToken: "token" } }) };
    }
    throw new Error(`뜻밖의 주소 ${url}`);
  };
}

test("콘서트 시간대 — 2026-12-20 하루(+자정 넘긴 방종)에만 공식 채널을 감시한다", () => {
  assert.equal(inConcertWindow(KST("2026-12-19T23:59:59")), false);
  assert.equal(inConcertWindow(KST("2026-12-20T00:00:00")), true);
  assert.equal(inConcertWindow(KST("2026-12-20T19:00:00")), true);
  assert.equal(inConcertWindow(KST("2026-12-21T03:59:59")), true);
  assert.equal(inConcertWindow(KST("2026-12-21T04:00:00")), false);
  assert.equal(findMember("official").channelId, "19756e03390de6b00dad0db88e0bb058");
  assert.equal(findMember("official").name, "스텔라이브 공식");
  // 콘서트 당일 감시해도 멤버 선택지(15명)에는 공식 채널이 들어가지 않는다.
  assert.equal(MEMBERS.length, 15);
});

test("matchStageMentions — 이름·애칭·오시마크를 잡고, 다른 낱말 속 글자는 뺀다", () => {
  assert.deepEqual(matchStageMentions("아오쿠모 린!!"), ["rin"]);
  assert.deepEqual(matchStageMentions("린 나와라"), ["rin"]);
  assert.deepEqual(matchStageMentions("그린 조명 예쁘다"), []); // '그린'의 린은 빼고
  assert.deepEqual(matchStageMentions("어린이날"), []);
  const tabiOnly = matchStageMentions("타비랑 같이 봐요");
  assert.ok(tabiOnly.includes("tabi"));
  assert.equal(tabiOnly.includes("rang"), false); // '타비랑'의 랑은 빼고
  assert.ok(matchStageMentions("☪️ 유니 최고").includes("yuni"));
  assert.ok(matchStageMentions("강지형 나와").includes("gangji"));
  assert.ok(matchStageMentions("타비 타비 타비").includes("tabi"));
  assert.deepEqual(matchStageMentions("그냥 잡담"), []);
  assert.deepEqual(matchStageMentions(""), []);
  assert.deepEqual(matchStageMentions(null), []);
});

test("createStageDetector — 30초 창에 8회 이상 몰리면 등장, 같은 멤버는 4분 쿨다운", () => {
  const detector = createStageDetector();
  assert.equal(STAGE_DEFAULTS.windowMs, 30000);
  assert.equal(STAGE_DEFAULTS.minMentions, 8);
  assert.equal(STAGE_DEFAULTS.cooldownMs, 240000);

  const start = KST("2026-12-20T19:10:00");
  for (let i = 0; i < 7; i += 1) {
    detector.record("아오쿠모 린 나와라", start + i * 1000);
  }
  assert.equal(detector.flush(start + 8000).length, 0);

  detector.record("린!!", start + 9000);
  const hit = detector.flush(start + 10000);
  assert.equal(hit.length, 1);
  assert.equal(hit[0].memberId, "rin");
  assert.equal(hit[0].mentions, 8);
  assert.equal(hit[0].windowMs, 30000);

  // 쿨다운(4분) 안에는 더 몰려도 다시 알리지 않는다.
  for (let i = 0; i < 20; i += 1) detector.record("린 최고", start + 20000 + i * 1000);
  assert.equal(detector.flush(start + 60000).length, 0);

  // 4분이 지나면 다시 잡는다.
  const later = start + 250000;
  for (let i = 0; i < 8; i += 1) detector.record("린", later + i * 1000);
  const again = detector.flush(later + 10000);
  assert.equal(again.length, 1);
  assert.equal(again[0].memberId, "rin");

  // 창(30초)을 벗어난 오래된 언급은 세지 않는다.
  const other = createStageDetector();
  for (let i = 0; i < 8; i += 1) other.record("타비", start + i * 1000);
  assert.equal(other.flush(start + 60_000).length, 0);
});

test("공식 채널 세션 — 콘서트 당일 멤버 이름이 몰리면 무대 이벤트·타임라인 태그가 남는다", async () => {
  const now = KST("2026-12-20T19:30:00");
  const store = createStore({ dir: tmpDir() });
  const chat = fakeChat();
  const stageEvents = [];
  const collector = createCollector({
    store,
    config: { members: [tabi] },
    fetchImpl: liveFetch({ now }),
    openChatImpl: chat.impl,
    now: () => now,
    onStage: (event) => {
      stageEvents.push(event);
    },
  });

  await collector.tick();
  assert.equal(collector.status().live.length, 1);
  assert.equal(collector.status().live[0].id, "official");
  assert.equal(chat.handlers.open.chatChannelId, "OFFICIAL_CHAT");

  // 방송 시작 30분 지났으니 이제 채팅이 몰린다 — '아오쿠모 린' 이름이 8번.
  for (let i = 0; i < 8; i += 1) {
    chat.handlers.open.onMessage([{ kind: "chat", msg: i % 2 ? "아오쿠모 린!" : "린 나와라!" }]);
  }
  collector.flushMember("official");

  assert.equal(stageEvents.length, 1);
  assert.equal(stageEvents[0].memberId, "rin");
  assert.equal(stageEvents[0].memberName, "아오쿠모 린");
  assert.equal(stageEvents[0].mentions, 8);
  assert.equal(stageEvents[0].member.id, "official");

  const session = store.recent({ limit: 1 })[0];
  assert.equal(session.memberId, "official");
  assert.equal(session.stages.length, 1);
  assert.equal(session.stages[0].memberName, "아오쿠모 린");

  // 타임라인·하이라이트 임베드에 [멤버 등장: OOO] 태그가 붙는다.
  const timeline = buildTimelineText({ ...session, videoNo: 12345 });
  assert.match(timeline, /🎤 \[멤버 등장: 아오쿠모 린\]/);
  const embed = buildHighlightEmbed(OFFICIAL_MEMBER, { ...session, videoNo: 12345 }, { top: 5 });
  assert.match(embed.description, /🎤 \[멤버 등장: 아오쿠모 린\]/);
});

test("콘서트 시간대가 아니면 공식 채널은 쉬고, 콘서트가 끝난 뒤엔 열려 있던 세션을 닫는다", async () => {
  const calls = [];
  let clock = KST("2026-12-19T19:30:00");
  const store = createStore({ dir: tmpDir() });
  const chat = fakeChat();
  const collector = createCollector({
    store,
    config: { members: [tabi] },
    fetchImpl: liveFetch({ now: clock, calls }),
    openChatImpl: chat.impl,
    now: () => clock,
  });

  await collector.tick();
  assert.equal(calls.some((url) => url.includes(OFFICIAL_MEMBER.channelId)), false);
  assert.equal(collector.status().members.length, 1); // 공식 채널은 감시 인원에 안 들어감

  // 콘서트 당일 19:30 — 공식 채널 감시 시작
  clock = KST("2026-12-20T19:30:00");
  await collector.tick();
  assert.equal(calls.some((url) => url.includes(`${OFFICIAL_MEMBER.channelId}/live-status`)), true);
  assert.equal(store.recent({ limit: 1 })[0].memberId, "official");
  const sessionId = store.recent({ limit: 1 })[0].id;

  // 다음 날 오전 4시가 지나면 공식 채널 감시를 멈추고 세션을 닫는다.
  clock = KST("2026-12-21T04:05:00");
  await collector.tick();
  assert.equal(store.getSession(sessionId).ended, true);
  assert.equal(collector.status().members.length, 1);
});

test("buildStageEmbed — \"🎤 지금 {멤버} 무대/등장 중!\" 임베드", () => {
  const embed = buildStageEmbed({
    memberId: "rin",
    memberName: "아오쿠모 린",
    mentions: 12,
    windowMs: 30000,
    at: KST("2026-12-20T19:30:00"),
    session: { title: "STELLIVE : OUR LITTLE CHRISTMAS" },
  });
  assert.equal(embed.title, "🎤 지금 아오쿠모 린 무대/등장 중!");
  assert.equal(embed.url, "https://chzzk.naver.com/19756e03390de6b00dad0db88e0bb058");
  assert.match(embed.description, /최근 30초 동안 채팅에서 \*\*12번\*\* 언급/);
  assert.match(embed.footer.text, /콘서트 무대 감지/);
});

test("notifyStage — 정해 둔 개인/테스트 채널 한 곳에만 보낸다", async () => {
  const sent = [];
  const channel = {
    send: async (payload) => {
      sent.push(payload);
      return { id: "m1" };
    },
  };
  const client = { channels: { cache: new Map([["999", channel]]) } };
  const event = { memberId: "rin", memberName: "아오쿠모 린", mentions: 9, windowMs: 30000, at: Date.now() };
  assert.equal(await notifyStage({ client, event, channelId: "999" }), 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].embeds[0].title, "🎤 지금 아오쿠모 린 무대/등장 중!");
  assert.deepEqual(sent[0].allowed_mentions, { parse: [] });

  // 채널 id 가 없으면 아무 데도 보내지 않는다(공개 서버 전체 발송 없음).
  assert.equal(await notifyStage({ client, event, channelId: "" }), 0);
  assert.equal(await notifyStage({ client, event, channelId: "404" }), 0);
  assert.equal(sent.length, 1);
});

test("실시간 임베드 — summary.stage 가 있으면 [멤버 등장: OOO] 줄을 붙인다", () => {
  const embed = buildRealtimeEmbed(
    tabi,
    {
      session: { title: "콘서트", openAt: KST("2026-12-20T19:00:00") },
      summary: { trigger: "spike", ratio: 3.1, perMin: 200, keywords: [], stage: { memberId: "rin", memberName: "아오쿠모 린" } },
      at: KST("2026-12-20T19:30:00"),
      now: KST("2026-12-20T19:30:00"),
    }
  );
  assert.match(embed.description, /🎤 \[멤버 등장: 아오쿠모 린\]/);
});
