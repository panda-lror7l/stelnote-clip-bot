import test from "node:test";
import assert from "node:assert/strict";
import {
  buildHighlightEmbed,
  buildRealtimeEmbed,
  buildSessionPayload,
  buildDigestPayload,
  guildWantsMember,
} from "../src/notify.js";

const member = { id: "tabi", name: "아라하시 타비", color: "#a9e5ff" };

const session = {
  id: "tabi:L1",
  memberId: "tabi",
  memberName: "아라하시 타비",
  title: "테스트 방송",
  openAt: Date.parse("2026-12-14T21:00:00+09:00"),
  endAt: Date.parse("2026-12-14T23:40:00+09:00"),
  chat: 12345,
  videoNo: 16540256,
  peaks: [
    { offsetSec: 2530, reason: "채팅 3.4배 · 분당 120", count: 34 },
    { offsetSec: 600, reason: "후원 2", count: 12 },
  ],
};

test("방송 임베드 — 피크마다 그 시점 링크", () => {
  const embed = buildHighlightEmbed(member, session);
  assert.equal(embed.author.name, "아라하시 타비 · 하이라이트");
  assert.equal(embed.title, "테스트 방송");
  assert.equal(embed.url, "https://chzzk.naver.com/video/16540256?currentTime=2530");
  assert.equal(embed.color, 0xa9e5ff);
  assert.match(embed.description, /\[00:42:10\]\(https:\/\/chzzk\.naver\.com\/video\/16540256\?currentTime=2530\)/);
  assert.match(embed.description, /\[00:10:00\]\(https:\/\/chzzk\.naver\.com\/video\/16540256\?currentTime=600\)/);
  assert.match(embed.footer.text, /비공식 팬 도구/);
  assert.match(embed.footer.text, /12,345건/);
});

test("피크가 없으면 문구로 채운다", () => {
  const embed = buildHighlightEmbed(member, { ...session, peaks: [] });
  assert.match(embed.description, /찾지 못했어요/);
});

test("임베드 주제 배지 — 분류되는 제목에만 author 뒤에 붙는다", () => {
  const tagged = buildHighlightEmbed(member, { ...session, title: "마인크래프트 저챗" });
  assert.equal(tagged.author.name, "아라하시 타비 · 하이라이트 · 🎮 게임");
  assert.equal(tagged.title, "마인크래프트 저챗", "제목은 그대로 둔다");
  assert.equal(tagged.description, buildHighlightEmbed(member, session).description, "피크 목록·설명 줄은 그대로");

  const plain = buildHighlightEmbed(member, session);
  assert.equal(plain.author.name, "아라하시 타비 · 하이라이트", "기타는 배지를 붙이지 않는다");

  const realtimeTagged = buildRealtimeEmbed(member, {
    session: { ...session, title: "노래방에서 신곡 부르기" },
    summary: { ratio: 2.1, perMin: 80, trigger: "spike" },
    now: session.openAt + 600_000,
  });
  assert.equal(realtimeTagged.author.name, "아라하시 타비 · 지금 하이라이트 · 🎵 노래");

  const realtimePlain = buildRealtimeEmbed(member, {
    session,
    summary: { ratio: 2.1, perMin: 80, trigger: "spike" },
    now: session.openAt + 600_000,
  });
  assert.equal(realtimePlain.author.name, "아라하시 타비 · 지금 하이라이트");
});

test("보낼 본문 — 멘션 알림 없음", () => {
  const payload = buildSessionPayload(member, session);
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.equal(payload.embeds.length, 1);
});

test("구독 판정", () => {
  assert.equal(guildWantsMember({ members: "all" }, "nana"), true);
  assert.equal(guildWantsMember({ members: ["tabi"] }, "tabi"), true);
  assert.equal(guildWantsMember({ members: ["tabi"] }, "nana"), false);
  assert.equal(guildWantsMember(null, "tabi"), false);
});

test("아침 요약 — 어제 방송을 멤버별 임베드로", () => {
  const payload = buildDigestPayload([session, { ...session, id: "nana:L1", memberId: "nana", videoNo: 555 }], {
    top: 1,
    date: "2026-12-13",
  });
  assert.equal(payload.embeds.length, 2);
  assert.match(payload.content, /어제|2026-12-13/);
  assert.match(payload.embeds[0].author.name, /아라하시 타비/);
  assert.equal(payload.embeds[1].color, 0xff8ca1);
  assert.equal(payload.embeds[0].description.split("\n").length, 1);
});
