import test from "node:test";
import assert from "node:assert/strict";
import {
  extractKeywords,
  stripParticle,
  isKeywordCandidate,
  cleanKeywords,
  pruneTexts,
  KEYWORD_LIMIT,
} from "../src/keywords.js";
import { compressBins, sparkline, sessionSparkline, SPARK_BINS, SPARK_CHARS } from "../src/sparkline.js";
import {
  TIMELINE_BUTTON_PREFIX,
  TIMELINE_BUTTON_LABEL,
  timelineButtonRow,
  parseTimelineSessionId,
  buildTimelineText,
  buildTimelineContent,
  handleTimelineButton,
} from "../src/timeline.js";
import { buildSessionPayload, buildHighlightEmbed, buildRealtimeEmbed } from "../src/notify.js";

const tabi = { id: "tabi", name: "아라하시 타비", color: "#a9e5ff" };

const session = {
  id: "tabi:L1",
  memberId: "tabi",
  memberName: "아라하시 타비",
  title: "테스트 방송",
  openAt: Date.parse("2026-12-14T21:00:00+09:00"),
  chat: 12345,
  videoNo: 16540256,
  flow: [1, 2, 5, 9, 14, 8, 3, 1],
  peaks: [
    { offsetSec: 2530, reason: "채팅 3.4배 · 분당 204", count: 34, ratio: 3.4, perMin: 204, keywords: ["레전드", "미쳤다"] },
    { offsetSec: 600, reason: "채팅 2.4배", count: 12, ratio: 2.4, perMin: 144, keywords: ["노래"] },
  ],
};

test("인기 단어 — 불용어·조사·ㅋㅋ·? 를 빼고 많이 나온 상위 3개", () => {
  assert.equal(KEYWORD_LIMIT, 3);
  const words = extractKeywords([
    "레전드",
    "레전드를 레전드가 레전드는",
    "미쳤다 미쳤다",
    "노래",
    "진짜 진짜 진짜",
    "ㅋㅋㅋㅋ",
    "?",
    "https://chzzk.naver.com/live/abc",
    "오늘 노래 좋다",
  ]);
  assert.deepEqual(words, ["레전드", "미쳤다", "노래"]);

  assert.equal(stripParticle("노래를"), "노래");
  assert.equal(stripParticle("레전드가"), "레전드");
  assert.equal(stripParticle("레전드에"), "레전드");
  assert.equal(stripParticle("미쳤다"), "미쳤다");
  assert.equal(stripParticle("밥을"), "밥을", "두 글자는 조사를 떼지 않는다");
  assert.equal(isKeywordCandidate("ㅋㅋㅋ"), false);
  assert.equal(isKeywordCandidate("?"), false);
  assert.equal(isKeywordCandidate("진짜"), false);
  assert.equal(isKeywordCandidate("노래"), true);
  assert.deepEqual(extractKeywords([]), []);
  assert.deepEqual(extractKeywords([{ text: "레전드" }, { msg: "레전드" }]), ["레전드"]);
  assert.deepEqual(cleanKeywords(["a", "b", "c", "d"]), ["a", "b", "c"]);
});

test("키워드 버퍼 — 오래된 채팅은 20초 버퍼에서 걷어낸다", () => {
  const now = 100_000;
  const rows = [
    { at: now - 25_000, text: "옛날" },
    { at: now - 5_000, text: "최근" },
  ];
  assert.deepEqual(
    pruneTexts(rows, now, { windowMs: 20_000 }).map((r) => r.text),
    ["최근"]
  );
});

test("스파크라인 — 14칸으로 압축하고 가장 센 칸을 █ 로", () => {
  assert.equal(SPARK_BINS, 14);
  assert.equal(SPARK_CHARS.length, 8);
  assert.equal(sparkline([]), "");
  assert.equal(sparkline([0, 0, 0]), "▁▁▁");
  const flat = compressBins(new Array(30).fill(0).map((_, i) => i), 14);
  assert.equal(flat.length, 14);
  const line = sparkline(new Array(30).fill(0).map((_, i) => i), { bins: 14 });
  assert.equal([...line].length, 14);
  assert.equal(line.slice(-1), "█");
  assert.equal([...sparkline([5, 5, 5])].every((ch) => ch === "█"), true);

  const sessionLine = sessionSparkline(session);
  assert.equal([...sessionLine].length, 8, "흐름이 8칸이면 8칸");
  assert.equal(sessionSparkline({}), "");
});

test("방종 요약 임베드에 스파크라인과 타임라인 버튼이 붙는다", () => {
  const embed = buildHighlightEmbed(tabi, session);
  assert.match(embed.description, /📈 채팅 흐름/);
  assert.ok(embed.description.includes("`" + sessionSparkline(session) + "`"));

  const payload = buildSessionPayload(tabi, session);
  assert.equal(payload.components.length, 1);
  const row = payload.components[0];
  assert.equal(row.type, 1);
  assert.equal(row.components[0].style, 2);
  assert.equal(row.components[0].label, TIMELINE_BUTTON_LABEL);
  assert.equal(row.components[0].custom_id, `${TIMELINE_BUTTON_PREFIX}:tabi:L1`);
  assert.deepEqual(payload.allowed_mentions, { parse: [] });

  // 흐름이 없는 예전 세션에는 스파크라인을 붙이지 않는다.
  const old = buildHighlightEmbed(tabi, { ...session, flow: [] });
  assert.equal(old.description.includes("📈 채팅 흐름"), false);
});

test("실시간 임베드 — 인기 단어 줄은 있을 때만 붙는다", () => {
  const withWords = buildRealtimeEmbed(tabi, {
    session,
    summary: { ratio: 3.4, perMin: 204, trigger: "spike", laughShare: 0.1, keywords: ["레전드", "미쳤다", "노래"] },
    now: session.openAt + 70 * 60 * 1000,
  });
  assert.match(withWords.description, /💬 주요 반응 · 레전드 · 미쳤다 · 노래/);

  const noWords = buildRealtimeEmbed(tabi, {
    session,
    summary: { ratio: 3.4, perMin: 204, trigger: "spike" },
    now: session.openAt + 70 * 60 * 1000,
  });
  assert.equal(noWords.description.includes("💬"), false);
});

test("타임라인 — 시간순으로 정렬하고 키워드를 괄호에 넣는다", () => {
  const text = buildTimelineText(session);
  const lines = text.split("\n");
  assert.equal(lines[0], "🎬 아라하시 타비 · 테스트 방송");
  assert.equal(lines[1], "00:10:00 🔥 2.4배 (노래)");
  assert.equal(lines[2], "00:42:10 🔥 3.4배 (레전드, 미쳤다)");
  assert.equal(lines[3], "https://chzzk.naver.com/video/16540256");

  // 다시보기 URL이 없어도 타임라인 텍스트는 나온다.
  const noVideo = buildTimelineText({ ...session, videoNo: 0 });
  assert.match(noVideo, /00:42:10 🔥 3\.4배/);
  assert.equal(noVideo.includes("chzzk.naver.com/video"), false);

  const content = buildTimelineContent(session);
  assert.match(content, /^📋/);
  assert.match(content, /```/);
  assert.ok(content.includes("00:42:10 🔥 3.4배"));
});

test("타임라인 버튼 — custom_id 파싱과 ephemeral 응답", async () => {
  const row = timelineButtonRow("tabi:L1");
  assert.equal(row.components[0].label, "📋 타임라인 복사");
  assert.equal(parseTimelineSessionId(row.components[0].custom_id), "tabi:L1");
  assert.equal(parseTimelineSessionId("other:1"), "");
  assert.equal(timelineButtonRow(""), null);

  const reply = async function (payload) {
    this.replied = payload;
    return payload;
  };
  const store = { getSession: (id) => (id === "tabi:L1" ? session : null) };

  const interaction = { customId: `${TIMELINE_BUTTON_PREFIX}:tabi:L1`, reply };
  await handleTimelineButton({ interaction, store });
  assert.equal(interaction.replied.ephemeral, true);
  assert.match(interaction.replied.content, /00:42:10 🔥 3\.4배 \(레전드, 미쳤다\)/);

  const missing = { customId: `${TIMELINE_BUTTON_PREFIX}:tabi:없음`, reply };
  await handleTimelineButton({ interaction: missing, store });
  assert.match(missing.replied.content, /찾지 못했어요/);
});
