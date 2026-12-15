import test from "node:test";
import assert from "node:assert/strict";
import { commandDefinitions, parseMemberValue, memberSuggestions, describeSettings, describeRecent, describeStatus, MEMBER_CHOICES, MODE_CHOICES } from "../src/commands.js";

test("명령어 정의 — 디스코드가 받는 모양", () => {
  const commands = commandDefinitions();
  assert.equal(commands.length, 3);
  const command = commands.find((item) => item.name === "하이라이트");
  assert.equal(command.name, "하이라이트");
  assert.ok(command.description.length <= 100);
  const names = command.options.map((option) => option.name);
  assert.deepEqual(names, ["설정", "보기", "상태", "끄기"]);
  for (const sub of command.options) {
    assert.equal(sub.type, 1);
    assert.ok(sub.description.length > 0 && sub.description.length <= 100);
  }
  const settings = command.options.find((o) => o.name === "설정");
  const channel = settings.options.find((o) => o.name === "채널");
  assert.equal(channel.type, 7);
  assert.equal(channel.required, true);
  assert.deepEqual(channel.channel_types, [0, 5]);
  const memberOption = settings.options.find((o) => o.name === "멤버");
  assert.equal(memberOption.autocomplete, true);
  assert.equal(memberOption.choices, undefined);
  assert.equal(MEMBER_CHOICES.length, 16);
});

test("멤버 옵션 값 해석", () => {
  assert.equal(parseMemberValue("all"), "all");
  assert.equal(parseMemberValue("전체"), "all");
  assert.deepEqual(parseMemberValue("tabi"), ["tabi"]);
  assert.deepEqual(parseMemberValue("아라하시 타비"), ["tabi"]);
  assert.deepEqual(parseMemberValue("아라하시 타비, 아카네 리제"), ["tabi", "lize"]);
  assert.deepEqual(parseMemberValue("tabi,lize"), ["tabi", "lize"]);
  assert.deepEqual(parseMemberValue("없는사람"), []);
});

test("자동완성 — 쉼표로 이어 고를 수 있다", () => {
  const all = memberSuggestions("");
  assert.equal(all[0].value, "all");
  assert.equal(all.length, 16);

  const two = memberSuggestions("아라하시 타비, 리");
  assert.ok(two.length > 0);
  assert.equal(two[0].name, "아라하시 타비, 아카네 리제");
  assert.equal(two[0].value, "아라하시 타비, 아카네 리제");

  const tabi = memberSuggestions("타비");
  assert.equal(tabi[0].value, "아라하시 타비");
});

test("설정 문구", () => {
  const text = describeSettings({ id: "1", channelId: "123456789012345678", members: ["tabi", "lize"], mode: "both" });
  assert.match(text, /<#123456789012345678>/);
  assert.match(text, /아라하시 타비/);
  assert.match(text, /아카네 리제/);
  assert.match(text, /방종 직후 \+ 아침/);

  const all = describeSettings({ id: "1", channelId: "1", members: "all", mode: "instant" });
  assert.match(all, /전체 멤버/);
  assert.match(all, /방종 직후/);
  assert.match(describeSettings(null), /아직 설정이 없어요/);
});

test("알림 시점 선택지 — 다섯 가지, 실시간이 기본", () => {
  const settings = commandDefinitions()[0].options.find((o) => o.name === "설정");
  const modeOption = settings.options.find((o) => o.name === "알림");
  assert.equal(modeOption.choices.length, 5);
  assert.deepEqual(
    modeOption.choices.map((c) => c.value),
    ["realtime_and_instant", "realtime", "instant", "both", "morning"]
  );
  assert.equal(MODE_CHOICES.length, 5);
  assert.match(describeSettings({ id: "1", channelId: "1", members: "all", mode: "realtime_and_instant" }), /실시간 \+ 방종 요약/);
});

test("최근 목록 문구 — 시점 링크가 들어간다", () => {
  const session = {
    memberId: "tabi",
    memberName: "아라하시 타비",
    title: "테스트 방송",
    videoNo: 16540256,
    peaks: [{ offsetSec: 2530, reason: "채팅 3.4배", count: 34 }],
  };
  const text = describeRecent([session]);
  assert.match(text, /아라하시 타비/);
  assert.match(text, /00:42:10/);
  assert.match(text, /https:\/\/chzzk\.naver\.com\/video\/16540256\?currentTime=2530/);
  assert.match(describeRecent([]), /아직 저장된 하이라이트가 없어요/);
});

test("상태 문구", () => {
  const store = {
    stats: () => ({ sessions: 3, withVideo: 2, guilds: 1 }),
    guilds: () => [{ id: "1", channelId: "2", members: "all", mode: "instant" }],
  };
  const collector = {
    status: () => ({ members: new Array(15).fill(0), live: [{ name: "아라하시 타비" }], lastPollAt: Date.now(), lastPollError: "" }),
  };
  const text = describeStatus({ collector, store });
  assert.match(text, /감시 인원 · 15명/);
  assert.match(text, /방송 중 · 1명/);
  assert.equal(MEMBER_CHOICES.length, 16);
});
