import test from "node:test";
import assert from "node:assert/strict";
import { commandDefinitions, parseMemberValue, memberSuggestions, describeSettings, describeRecent, describeStatus, handleCommand, hasHighlight, MEMBER_CHOICES, MODE_CHOICES } from "../src/commands.js";

test("명령어 정의 — 디스코드가 받는 모양", () => {
  const commands = commandDefinitions();
  assert.equal(commands.length, 4);
  const command = commands.find((item) => item.name === "하이라이트");
  assert.equal(command.name, "하이라이트");
  assert.ok(command.description.length <= 100);
  const names = command.options.map((option) => option.name);
  assert.deepEqual(names, ["설정", "보기", "상태", "내설정", "방해금지", "끄기"]);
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

test("최근 목록 — 분류되는 제목에만 주제 배지를 붙인다", () => {
  const tagged = { ...doneSession(40000001), title: "마인크래프트 저챗" };
  const plain = doneSession(40000002);
  const text = describeRecent([tagged, plain]);
  const [first, second] = text.split("\n");
  assert.match(first, /^\*\*아라하시 타비\*\* · 🎮 게임 · 마인크래프트 저챗 · /);
  assert.match(second, /^\*\*아라하시 타비\*\* · 끝난 방송 40000002 · /);
  assert.equal(second.includes("게임"), false, "기타 제목에는 배지가 없다");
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

// 회귀: 최신 세션이 진행 중 생방(videoNo 없음)으로 채워져 있어도, 그 뒤에 있는
// 다시보기 + 하이라이트 세션이 `/하이라이트 보기` 에서 빠지지 않아야 한다.
function liveSession(i) {
  return {
    memberId: "tabi",
    memberName: "아라하시 타비",
    title: `진행 중 방송 ${i}`,
    openAt: 1800000000000 + i,
    ended: false,
    peaks: [],
  };
}

function doneSession(videoNo, memberId = "tabi") {
  return {
    memberId,
    memberName: "아라하시 타비",
    title: `끝난 방송 ${videoNo}`,
    videoNo,
    ended: true,
    peaks: [{ offsetSec: 2530, reason: "채팅 3.4배", count: 34 }],
  };
}

/** 실제 store.recent 와 같이 최신순으로 limit 개까지만 돌려주는 가짜 저장소. */
function fakeStore(all) {
  return {
    recent({ memberId = "", limit = 10 } = {}) {
      const rows = [];
      for (const s of all) {
        if (memberId && s.memberId !== String(memberId)) continue;
        rows.push(s);
        if (rows.length >= limit) break;
      }
      return rows;
    },
  };
}

function viewInteraction({ member = null, count = null } = {}) {
  const interaction = {
    guildId: "guild-1",
    memberPermissions: { has: () => false },
    options: {
      getSubcommand: () => "보기",
      getString: () => member,
      getInteger: () => count,
    },
    reply: async (payload) => {
      interaction.replied = payload;
      return payload;
    },
  };
  return interaction;
}

test("최근 목록 — 진행 중 생방이 앞에 몰려도 하이라이트는 보인다", async () => {
  const all = [...Array.from({ length: 10 }, (_, i) => liveSession(i)), doneSession(16540256)];

  // describeRecent 는 자르기 전에 거른다.
  const text = describeRecent(all, { limit: 5 });
  assert.doesNotMatch(text, /아직 저장된 하이라이트가 없어요/);
  assert.match(text, /16540256/);

  // 실제 명령 흐름도 같아야 한다(예전엔 앞 5개를 잘라 넘겨서 빈 목록이 됐다).
  const interaction = viewInteraction({ count: 5 });
  await handleCommand({ interaction, store: fakeStore(all), collector: {} });
  assert.match(interaction.replied.content, /16540256/);
  assert.doesNotMatch(interaction.replied.content, /아직 저장된 하이라이트가 없어요/);
});

test("최근 목록 — 개수 옵션만큼만, 최신 하이라이트부터", async () => {
  const all = [...Array.from({ length: 12 }, (_, i) => liveSession(i)), doneSession(20000001), doneSession(20000002)];
  const interaction = viewInteraction({ count: 1 });
  await handleCommand({ interaction, store: fakeStore(all), collector: {} });
  const lines = interaction.replied.content.split("\n");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /20000001/);

  const two = viewInteraction({ count: 2 });
  await handleCommand({ interaction: two, store: fakeStore(all), collector: {} });
  assert.equal(two.replied.content.split("\n").length, 2);

  // 옵션을 안 넣으면 기본 5개
  const five = viewInteraction();
  const many = [...Array.from({ length: 8 }, (_, i) => doneSession(30000000 + i)), ...Array.from({ length: 4 }, (_, i) => liveSession(i))];
  await handleCommand({ interaction: five, store: fakeStore(many), collector: {} });
  assert.equal(five.replied.content.split("\n").length, 5);
});

test("최근 목록 — 멤버를 고르면 그 멤버 것만", async () => {
  const all = [...Array.from({ length: 6 }, (_, i) => liveSession(i)), doneSession(16540256, "tabi"), doneSession(16540999, "lize")];
  const interaction = viewInteraction({ member: "아카네 리제" });
  await handleCommand({ interaction, store: fakeStore(all), collector: {} });
  assert.match(interaction.replied.content, /16540999/);
  assert.doesNotMatch(interaction.replied.content, /16540256/);
});

test("hasHighlight — 다시보기와 시점이 모두 있어야 한다", () => {
  assert.equal(hasHighlight(doneSession(1)), true);
  assert.equal(hasHighlight(liveSession(0)), false);
  assert.equal(hasHighlight({ videoNo: 1, peaks: [] }), false);
  assert.equal(hasHighlight(null), false);
});

test("끄기 — 설정을 지우고 콘솔에 누가 껐는지 남긴다", async () => {
  const removed = [];
  const store = {
    removeGuild: (id) => {
      removed.push(id);
      return true;
    },
  };
  const lines = [];
  const interaction = {
    guildId: "1546731361757569125",
    memberPermissions: { has: () => true },
    user: { tag: "지용#0001", id: "900000000000000001" },
    options: { getSubcommand: () => "끄기" },
    reply: async (payload) => {
      interaction.replied = payload;
      return payload;
    },
  };

  await handleCommand({ interaction, store, collector: {}, log: (line) => lines.push(String(line)) });

  assert.deepEqual(removed, ["1546731361757569125"]);
  assert.match(interaction.replied.content, /껐어요/);
  assert.match(lines.join("\n"), /\[clip\] 설정 해제 — 길드 1546731361757569125 · 지용#0001/);
});

test("끄기 — 켜 둔 설정이 없을 때도 콘솔에 남긴다", async () => {
  const lines = [];
  const interaction = {
    guildId: "1",
    memberPermissions: { has: () => true },
    user: { id: "900000000000000002" },
    options: { getSubcommand: () => "끄기" },
    reply: async (payload) => {
      interaction.replied = payload;
      return payload;
    },
  };

  await handleCommand({
    interaction,
    store: { removeGuild: () => false },
    collector: {},
    log: (line) => lines.push(String(line)),
  });

  assert.match(interaction.replied.content, /켜 둔 알림이 없어요/);
  assert.match(lines.join("\n"), /\[clip\] 설정 해제 — 길드 1 · 900000000000000002 \(켜 둔 설정 없음\)/);
});
