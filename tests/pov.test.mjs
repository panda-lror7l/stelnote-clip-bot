import assert from "node:assert/strict";
import test from "node:test";
import { commandDefinitions } from "../src/commands.js";
import { registerCommands } from "../src/discord.js";
import {
  STATUS_LABELS,
  computeAllTargets,
  computeShift,
  eventCoversDate,
  findEventsForMemberOnDate,
  findEventsOnDate,
  formatTime,
  kstDateKey,
  normalizeTimeInput,
  parseDate,
  parseTime,
  partsOf,
  shiftBack,
} from "../src/pov/calc.js";
import FIXTURE_EVENTS from "../src/pov/fixtures.js";
import REAL_EVENTS from "../src/data/pov-events.js";
import { isFixtureEvent, loadPovEvents, realEventsOnly } from "../src/pov/data.js";
import {
  POV_COMMAND,
  POV_COMMAND_NAME,
  POV_GUILD_COMMANDS,
  guildCommandDefinitions,
  povEnabled,
  shortName,
} from "../src/pov/command.js";
import {
  ESTIMATED_NOTE,
  POV_MESSAGES,
  buildSharePayload,
  handlePovComponent,
  handlePovInteraction,
  handlePovModal,
  isPovChatCommand,
  isPovComponentInteraction,
  povCommand,
} from "../src/pov/handler.js";
import { POV_SESSION_TTL_MS, createPovSessionStore } from "../src/pov/sessions.js";

const USER = { id: "111111111111111111" };
const OTHER = { id: "222222222222222222" };
const TEST_GUILD = "900";
const TEST_CHANNEL = "555";
const NOW = Date.parse("2026-12-25T12:00:00.000Z");
const FIXTURES = FIXTURE_EVENTS;
const REAL = loadPovEvents({ env: {} });
const eventOf = (eventId) => FIXTURES.find((event) => event.eventId === eventId);
const newSessions = () => createPovSessionStore({ autoSweep: false });

function povEnv(extra = {}) {
  return { ENABLE_POV: "1", POV_FIXTURE: "1", ...extra };
}

function makeInteraction(kind, data = {}, { userId = USER.id, guildId = TEST_GUILD, channelId = TEST_CHANNEL, channel = null } = {}) {
  const record = { reply: [], update: [], showModal: [] };
  const interaction = {
    user: { id: userId },
    guildId,
    channelId,
    channel,
    record,
    replied: false,
    deferred: false,
    isRepliable: () => true,
    isButton: () => kind === "button",
    isStringSelectMenu: () => kind === "select",
    isAnySelectMenu: () => kind === "select",
    isModalSubmit: () => kind === "modal",
    isChatInputCommand: () => kind === "command",
    async reply(payload) {
      record.reply.push(payload);
      this.replied = true;
      return payload;
    },
    async update(payload) {
      record.update.push(payload);
      this.replied = true;
      return payload;
    },
    async showModal(modal) {
      record.showModal.push(modal);
      return modal;
    },
  };
  if (kind === "command") {
    interaction.commandName = data.commandName || POV_COMMAND_NAME;
    const options = data.options || {};
    interaction.options = {
      getString: (name) => (Object.prototype.hasOwnProperty.call(options, name) ? String(options[name]) : null),
    };
  }
  if (kind === "button" || kind === "select") {
    interaction.customId = data.customId;
    interaction.values = kind === "select" ? data.values || [] : undefined;
  }
  if (kind === "modal") {
    interaction.customId = data.customId;
    const values = data.values || {};
    interaction.fields = {
      getTextInputValue: (name) => (Object.prototype.hasOwnProperty.call(values, name) ? values[name] : undefined),
    };
  }
  return interaction;
}

async function runCommand(options, sessions = newSessions(), extra = {}) {
  const interaction = makeInteraction("command", { options }, extra);
  await povCommand({
    interaction,
    env: povEnv(extra.env),
    now: extra.now == null ? NOW : extra.now,
    loadEvents: extra.loadEvents ?? (() => FIXTURES),
    sessions,
  });
  return interaction;
}

async function runComponent(customId, sessions, { userId = USER.id, values, channel = null, env = {}, now = NOW, loadEvents } = {}) {
  const kind = Array.isArray(values) ? "select" : "button";
  const interaction = makeInteraction(kind, { customId, values: values || [] }, { userId, channel });
  await handlePovComponent({ interaction, env: povEnv(env), now, loadEvents: loadEvents ?? (() => FIXTURES), sessions });
  return interaction;
}

async function runModal(customId, value, sessions, { userId = USER.id, env = {}, now = NOW, loadEvents } = {}) {
  const interaction = makeInteraction("modal", { customId, values: { 시간: value } }, { userId });
  await handlePovModal({ interaction, env: povEnv(env), now, loadEvents: loadEvents ?? (() => FIXTURES), sessions });
  return interaction;
}

const replyOf = (interaction) => interaction.record.reply[0] || null;
const updateOf = (interaction) => interaction.record.update[0] || null;
const allComponents = (data) => ((data && data.components) || []).flatMap((row) => row.components || []);
const buttonsOf = (data) => allComponents(data).filter((component) => component.type === 2);
const selectsOf = (data) => allComponents(data).filter((component) => component.type === 3);
const linkUrls = (data) => buttonsOf(data).filter((button) => button.style === 5).map((button) => button.url);
const customIds = (data) => allComponents(data).map((component) => component.custom_id).filter(Boolean);
const textOf = (payload) => {
  const data = payload || {};
  const embeds = (data.embeds || [])
    .map((embed) =>
      [embed.title || "", embed.description || "", ...(embed.fields || []).map((field) => `${field.name}: ${field.value}`)].join("\n")
    )
    .join("\n");
  return [data.content || "", embeds].join("\n");
};
const sessionIdOf = (data, action) => {
  const hit = customIds(data).find((id) => id.startsWith(`pov:${action}:`));
  return hit ? hit.split(":")[2] : "";
};

function fakeChannel({ fail = null } = {}) {
  const sent = [];
  return {
    sent,
    async send(payload) {
      if (fail) throw fail;
      sent.push(payload);
      return { id: "msg-1" };
    },
  };
}

// ---- 데이터·격리 ----

test("예시 합방은 POV_FIXTURE=1 일 때만 읽히고, 실제 목록에는 demo- ID 가 남지 않는다", () => {
  const realOnly = loadPovEvents({ env: {} });
  assert.ok(realOnly.length > 0, "실제 목록이 들어 있다");
  assert.deepEqual(realOnly, REAL);
  assert.equal(realOnly.some((event) => event.eventId === "demo-" ) || realOnly.some((event) => event.eventId.startsWith("demo-")), false);
  assert.equal(realOnly.some((event) => event.fixture === true), false);
  assert.equal(realOnly.some((event) => event.eventId === "demo-1225"), false);

  const withFixtures = loadPovEvents({ env: { POV_FIXTURE: "1" } });
  assert.equal(withFixtures.length, FIXTURE_EVENTS.length + realOnly.length, "예시 + 실제 목록");
  const demo = withFixtures.find((event) => event.eventId === "demo-1225");
  assert.ok(demo, "예시 합방");
  assert.equal(demo.fixture, true);
  assert.deepEqual(
    demo.views.map((view) => [view.member, view.videoId, view.anchor, view.duration]),
    [
      ["tabi", "101", 1800, 9000],
      ["lize", "102", 900, 8100],
    ]
  );
  assert.deepEqual(demo.scenes, [{ title: "게임 시작", delta: 0 }]);

  assert.equal(isFixtureEvent(demo), true);
  assert.equal(isFixtureEvent({ eventId: "demo-other" }), true);
  assert.equal(isFixtureEvent({ eventId: "2026-1225-tabi-lize" }), false);
  const mixed = realEventsOnly([
    { eventId: "demo-1225", fixture: true },
    { eventId: "real-1", title: "실제" },
    { eventId: "real-2", fixture: true },
  ]);
  assert.deepEqual(mixed.map((event) => event.eventId), ["real-1"]);
});

test("실제 등록 합방(2025-01-01~)은 형식·범위와 공개 링크 상태를 지킨다", () => {
  assert.ok(REAL_EVENTS.length >= 100, `실제 합방 ${REAL_EVENTS.length}건`);
  const ids = new Set();
  for (const event of REAL_EVENTS) {
    assert.equal(typeof event.eventId, "string");
    assert.ok(event.eventId.length > 0 && !event.eventId.startsWith("demo-"), event.eventId);
    assert.equal(ids.has(event.eventId), false, `중복 eventId ${event.eventId}`);
    ids.add(event.eventId);
    assert.ok(Number.isFinite(Date.parse(event.start)) && /[+-]\d{2}:\d{2}$/.test(event.start), `${event.eventId} start`);
    assert.ok(Number.isFinite(Date.parse(event.end)) && /[+-]\d{2}:\d{2}$/.test(event.end), `${event.eventId} end`);
    assert.ok(Date.parse(event.end) > Date.parse(event.start), `${event.eventId} 기간`);
    assert.ok(Date.parse(event.start) >= Date.parse("2025-01-01T00:00:00+09:00"), `${event.eventId} 2025-01-01 이후`);
    assert.ok(Array.isArray(event.views) && event.views.length >= 2, `${event.eventId} 참여자 2명 이상`);
    const members = new Set();
    const videoIds = new Set();
    for (const view of event.views) {
      assert.equal(members.has(view.member), false, `${event.eventId} 멤버 중복 ${view.member}`);
      members.add(view.member);
      assert.match(view.videoId, /^\d{1,20}$/, `${event.eventId} videoId`);
      assert.equal(videoIds.has(view.videoId), false, `${event.eventId} videoId 중복`);
      videoIds.add(view.videoId);
      assert.ok(Number.isInteger(view.duration) && view.duration > 0, `${event.eventId} duration`);
      assert.ok(Number.isInteger(view.anchor) && view.anchor >= 0 && view.anchor < view.duration, `${event.eventId} anchor 범위`);
      assert.equal(view.published, true, `${event.eventId} 공개 영상`);
      assert.ok(["estimated", "verified"].includes(view.status), `${event.eventId} 공개 시점 상태`);
    }
    for (const scene of event.scenes || []) {
      assert.equal(typeof scene.title, "string");
      assert.ok(Number.isInteger(scene.delta));
    }
    // 대상 영상의 보정 상태와 동일한 라벨을 표시한다.
    const anyView = event.views[0];
    const shifted = computeShift({ event, sourceMember: event.views[1].member, sourceSec: event.views[1].anchor, targetMember: anyView.member });
    assert.equal(shifted.ok, true, `${event.eventId} 계산`);
    assert.equal(shifted.status, anyView.status);
    assert.equal(shifted.statusLabel, anyView.status === "verified" ? "보정 완료" : "예상 시점");
    assert.equal(shifted.link, `https://chzzk.naver.com/video/${anyView.videoId}?currentTime=${shifted.targetSec}`);
  }
});

test("실제 등록 합방 수 — 2025년 62건·2026년 128건, 예시 데이터가 섞이지 않는다", () => {
  assert.equal(REAL_EVENTS.length, 190);
  const years = REAL_EVENTS.reduce((acc, event) => {
    const year = event.start.slice(0, 4);
    acc[year] = (acc[year] || 0) + 1;
    return acc;
  }, {});
  assert.deepEqual(years, { "2025": 62, "2026": 128 });
  const statuses = new Set(REAL_EVENTS.flatMap((event) => event.views.map((view) => view.status)));
  assert.ok([...statuses].every((status) => status === "estimated" || status === "verified"));
  assert.equal(REAL_EVENTS.reduce((sum, event) => sum + event.views.length, 0), 562, "멤버별 다시보기 562개");

  const seenVideoIds = new Set();
  for (const event of REAL_EVENTS) {
    assert.equal(event.fixture === true, false, `${event.eventId} fixture 없음`);
    for (const view of event.views) {
      assert.equal(seenVideoIds.has(view.videoId), false, `다른 합방과 videoId 중복 ${view.videoId} (${event.eventId})`);
      seenVideoIds.add(view.videoId);
    }
  }

  const nine = REAL_EVENTS.find((event) => event.eventId === "2026-12-25-lize-tabi-shibuki-rin-nana-riko-toa-rang-mary");
  assert.ok(nine, "9인 합방 등록");
  assert.equal(nine.views.length, 9);
  assert.equal(new Set(nine.views.map((view) => view.member)).size, 9);
  const seven = REAL_EVENTS.find((event) => event.eventId === "2026-01-12-yuni-huya-hina-lize-shibuki-rin-riko");
  assert.ok(seven, "7인 합방 등록");
  assert.equal(seven.views.length, 7);
});

test("기능이 꺼져 있으면 예시 데이터가 설정돼 있어도 /다른시점 이 동작하지 않는다", async () => {
  const sessions = newSessions();
  const off = makeInteraction("command", { options: { 날짜: "2026.12.25", 멤버: "tabi" } });
  await povCommand({ interaction: off, env: { POV_FIXTURE: "1" }, now: NOW, loadEvents: () => FIXTURES, sessions });
  assert.equal(replyOf(off).flags, undefined);
  assert.equal(replyOf(off).ephemeral, true);
  assert.equal(replyOf(off).content, POV_MESSAGES.OFF);

  const noFixture = await runCommand({ 날짜: "2024.01.01", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }, sessions, {
    env: { POV_FIXTURE: "" },
    loadEvents: loadPovEvents,
  });
  assert.equal(replyOf(noFixture).content, POV_MESSAGES.NO_EVENT);
  assert.equal(sessions.size(), 0, "세션도 만들지 않는다");
});

// ---- 명령 정의·회귀 ----

test("/다른시점 은 전역 commandDefinitions() 가 아니라 테스트 서버 전용 목록에만 있다", () => {
  const globalNames = commandDefinitions().map((command) => command.name);
  assert.equal(globalNames.includes("다른시점"), false, "전역 등록 목록 불변");
  assert.deepEqual(globalNames, ["하이라이트", "봇", "대시보드", "제보"]);
  assert.deepEqual(POV_GUILD_COMMANDS, [POV_COMMAND]);
  assert.equal(POV_COMMAND.name, "다른시점");
  assert.equal(POV_COMMAND.type, 1);
  const byName = Object.fromEntries(POV_COMMAND.options.map((option) => [option.name, option]));
  assert.deepEqual(Object.keys(byName), ["날짜", "멤버", "시간", "대상"]);
  assert.equal(byName["날짜"].required, true);
  assert.equal(byName["멤버"].required, true);
  assert.equal(byName["시간"].required, false);
  assert.equal(byName["시간"].min_length, 8);
  assert.equal(byName["시간"].max_length, 64, "디스코드 이모지 토큰이 섞여 8자보다 길어져도 받는다");
  assert.equal(byName["대상"].required, false);
  assert.equal(byName["멤버"].choices.length, 15);
  assert.equal(byName["멤버"].choices.find((choice) => choice.value === "tabi").name, "아라하시 타비");
  assert.equal(shortName("tabi"), "타비");
  assert.equal(shortName("lize"), "리제");
  assert.ok(POV_COMMAND.description.length <= 100);
});

test("guildCommandDefinitions — ENABLE_POV=1 이고 POV_GUILD_ID 인 그 서버에만 /다른시점을 더한다", () => {
  const names = (list) => list.map((command) => command.name);
  assert.deepEqual(names(guildCommandDefinitions("900", {})), ["하이라이트", "봇", "대시보드", "제보"]);
  assert.deepEqual(
    names(guildCommandDefinitions("900", { ENABLE_POV: "1", POV_GUILD_ID: "900" })),
    ["하이라이트", "봇", "대시보드", "제보", "다른시점"]
  );
  assert.deepEqual(
    names(guildCommandDefinitions("901", { ENABLE_POV: "1", POV_GUILD_ID: "900" })),
    ["하이라이트", "봇", "대시보드", "제보"],
    "다른 서버에는 들어가지 않는다"
  );
  assert.deepEqual(
    names(guildCommandDefinitions("900", { ENABLE_POV: "1" })),
    ["하이라이트", "봇", "대시보드", "제보"],
    "POV_GUILD_ID 가 없으면 어느 서버에도 넣지 않는다"
  );
  assert.equal(povEnabled({ ENABLE_POV: "1" }), true);
  assert.equal(povEnabled({ ENABLE_POV: "true" }), false);
  assert.equal(povEnabled({}), false);
});

test("guildCommandDefinitions — POV_GUILD_ID 를 쉼표로 여러 서버 넣으면 그 서버들에만 /다른시점을 더한다", () => {
  const names = (list) => list.map((command) => command.name);
  const base = ["하이라이트", "봇", "대시보드", "제보"];
  const env = { ENABLE_POV: "1", POV_GUILD_ID: "900, 901" };
  assert.deepEqual(names(guildCommandDefinitions("900", env)), [...base, "다른시점"]);
  assert.deepEqual(names(guildCommandDefinitions("901", env)), [...base, "다른시점"]);
  assert.deepEqual(names(guildCommandDefinitions("902", env)), base, "목록에 없는 서버에는 들어가지 않는다");
  assert.deepEqual(names(guildCommandDefinitions("900", { ENABLE_POV: "1", POV_GUILD_ID: "901" })), base);
  assert.deepEqual(names(guildCommandDefinitions("900", { ENABLE_POV: "0", POV_GUILD_ID: "900,901" })), base);
  assert.deepEqual(names(guildCommandDefinitions("", { ENABLE_POV: "1", POV_GUILD_ID: "900,901" })), base);
});

test("registerCommands — POV_GUILD_ID 인 서버에만 /다른시점을 등록하고 나머지는 기본 4개만 유지한다", async () => {
  const sets = new Map();
  const makeGuild = (id, name) => ({
    id,
    name,
    commands: {
      async set(list) {
        sets.set(id, list.map((command) => command.name));
      },
    },
  });
  const fakeClient = {
    guilds: { cache: new Map([["900", makeGuild("900", "테스트 서버")], ["901", makeGuild("901", "다른 서버")]]) },
  };
  const quiet = () => {};

  await registerCommands(fakeClient, quiet, { ENABLE_POV: "1", POV_GUILD_ID: "900" });
  assert.deepEqual(sets.get("900"), ["하이라이트", "봇", "대시보드", "제보", "다른시점"]);
  assert.deepEqual(sets.get("901"), ["하이라이트", "봇", "대시보드", "제보"]);

  await registerCommands(fakeClient, quiet, { ENABLE_POV: "1" });
  assert.deepEqual(sets.get("900"), ["하이라이트", "봇", "대시보드", "제보"]);

  await registerCommands(fakeClient, quiet, { ENABLE_POV: "0", POV_GUILD_ID: "900" });
  assert.deepEqual(sets.get("900"), ["하이라이트", "봇", "대시보드", "제보"]);
});

test("registerCommands — POV_GUILD_ID 쉼표 목록에 있는 서버들에만 /다른시점을 등록한다", async () => {
  const sets = new Map();
  const makeGuild = (id, name) => ({
    id,
    name,
    commands: {
      async set(list) {
        sets.set(id, list.map((command) => command.name));
      },
    },
  });
  const fakeClient = {
    guilds: {
      cache: new Map([
        ["900", makeGuild("900", "테스트 서버")],
        ["901", makeGuild("901", "합방 서버")],
        ["902", makeGuild("902", "다른 서버")],
      ]),
    },
  };
  await registerCommands(fakeClient, () => {}, { ENABLE_POV: "1", POV_GUILD_ID: "900,901" });
  assert.deepEqual(sets.get("900"), ["하이라이트", "봇", "대시보드", "제보", "다른시점"]);
  assert.deepEqual(sets.get("901"), ["하이라이트", "봇", "대시보드", "제보", "다른시점"]);
  assert.deepEqual(sets.get("902"), ["하이라이트", "봇", "대시보드", "제보"]);
});

// ---- 라우터 ----

test("라우터 — isPovChatCommand·isPovComponentInteraction 이 /다른시점 과 pov: 식별자만 잡는다", () => {
  const cmd = makeInteraction("command", { commandName: "다른시점" });
  assert.equal(isPovChatCommand(cmd), true);
  assert.equal(isPovChatCommand(makeInteraction("command", { commandName: "하이라이트" })), false);
  assert.equal(isPovChatCommand(makeInteraction("button", { customId: "pov:back:abc" })), false);

  assert.equal(isPovComponentInteraction(makeInteraction("button", { customId: "pov:back:abc" })), true);
  assert.equal(isPovComponentInteraction(makeInteraction("select", { customId: "pov:target:abc", values: ["lize"] })), true);
  assert.equal(isPovComponentInteraction(makeInteraction("modal", { customId: "pov:time_modal:abc" })), true);
  assert.equal(isPovComponentInteraction(makeInteraction("button", { customId: "reply_report:clip:123" })), false);
  assert.equal(isPovComponentInteraction(makeInteraction("button", { customId: "clip_timeline:abc" })), false);
  assert.equal(isPovComponentInteraction(makeInteraction("command", { commandName: "다른시점" })), false);
  assert.equal(isPovComponentInteraction(null), false);
});

test("라우터 — 기능이 꺼져 있으면 /다른시점 도 pov: 버튼·입력 창도 작동하지 않는다", async () => {
  const sessions = newSessions();
  const command = makeInteraction("command", { options: { 날짜: "2026.12.25", 멤버: "tabi" } });
  await handlePovInteraction({ interaction: command, env: { POV_FIXTURE: "1" }, now: NOW, loadEvents: () => FIXTURES, sessions });
  assert.equal(replyOf(command).content, POV_MESSAGES.OFF);
  assert.equal(replyOf(command).ephemeral, true);

  const button = makeInteraction("button", { customId: "pov:back:abc" });
  await handlePovInteraction({ interaction: button, env: { POV_FIXTURE: "1" }, now: NOW, loadEvents: () => FIXTURES, sessions });
  assert.equal(replyOf(button).content, POV_MESSAGES.OFF);

  const modal = makeInteraction("modal", { customId: "pov:time_modal:abc", values: { 시간: "01:23:45" } });
  await handlePovInteraction({ interaction: modal, env: { POV_FIXTURE: "1" }, now: NOW, loadEvents: () => FIXTURES, sessions });
  assert.equal(replyOf(modal).content, POV_MESSAGES.OFF);
  assert.equal(sessions.size(), 0);
});

test("라우터 — handlePovInteraction 이 명령·버튼·입력 창을 종류별로 처리한다", async () => {
  const sessions = newSessions();
  const env = povEnv();

  const command = makeInteraction("command", { options: { 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" } });
  await handlePovInteraction({ interaction: command, env, now: NOW, loadEvents: () => FIXTURES, sessions });
  assert.match(replyOf(command).content, /타비 01:23:45 → 리제 01:08:45/);
  const sid = sessionIdOf(replyOf(command), "back");

  const back = makeInteraction("button", { customId: `pov:back:${sid}` });
  await handlePovInteraction({ interaction: back, env, now: NOW, loadEvents: () => FIXTURES, sessions });
  assert.match(textOf(updateOf(back)), /타비 01:23:35 → 리제 01:08:35/);

  const modal = makeInteraction("modal", { customId: `pov:time_modal:${sid}`, values: { 시간: "01:23:45" } });
  await handlePovInteraction({ interaction: modal, env, now: NOW, loadEvents: () => FIXTURES, sessions });
  assert.match(textOf(updateOf(modal)), /타비 01:23:45 → 리제 01:08:45/);
});

// ---- 입력 검증 ----

test("날짜·시간 형식과 달력 날짜를 검증한다", () => {
  assert.equal(parseDate("2026.12.25").key, "2026.12.25");
  assert.equal(parseDate("2026-12-25").key, "2026.12.25", "하이픈");
  assert.equal(parseDate("2026/12/25").key, "2026.12.25", "슬래시");
  assert.equal(parseDate("20261225").key, "2026.12.25", "붙여 쓰기");
  assert.equal(parseDate("26.12.25").key, "2026.12.25", "두 자리 연도");
  assert.equal(parseDate(" 2026.12.25 ").key, "2026.12.25", "양끝 공백");
  assert.equal(parseDate(" 20261225 ").key, "2026.12.25");
  assert.equal(parseDate("2026.02.30"), null, "없는 날짜");
  assert.equal(parseDate("2026-02-30"), null, "없는 날짜(하이픈)");
  assert.equal(parseDate("2026.13.01"), null);
  assert.equal(parseDate("20261301"), null);
  assert.equal(parseDate("2026.2.5"), null, "한 자리 월·일은 받지 않는다");
  assert.equal(parseDate("2026122"), null);
  assert.equal(parseDate(""), null);
  assert.equal(parseDate(null), null);
  assert.equal(parseTime("01:23:45"), 5025);
  assert.equal(parseTime("00:00:00"), 0);
  assert.equal(parseTime("23:59:59"), 86399);
  assert.equal(parseTime("01:60:00"), null);
  assert.equal(parseTime("24:00:00"), null);
  assert.equal(parseTime("01:23:60"), null);
  assert.equal(parseTime("1:23:45"), null);
  assert.equal(parseTime("01:23"), null);
  assert.equal(parseTime("01:23:45:67"), null);
  assert.equal(formatTime(5025), "01:23:45");
});

test("디스코드 서버 이모지가 :22: 를 삼킨 시간 입력도 원래 시각으로 되돌려 읽는다", () => {
  assert.equal(normalizeTimeInput("01<:22:1445450752121114725>32"), "01:22:32");
  assert.equal(parseTime("01<:22:1445450752121114725>32"), 4952);
  assert.equal(parseTime(" 01<:22:1445450752121114725>32 "), 4952, "양끝 공백 허용");
  assert.equal(parseTime("00<:05:123456789012345678>09"), 309);
  assert.equal(parseTime("<a:05:999999999999999999>12"), null, "HH:MM:SS 가 아닌 :05:12 는 거절");
  assert.equal(parseTime("01<:smile:123>32"), null, "숫자가 아닌 이모지 이름은 거절");
  assert.equal(parseTime("01<:22:123>60"), null, "초 범위 벗어남");
  assert.equal(parseTime("24<:00:123>00"), null, "시 범위 벗어남");
  assert.equal(formatTime(0), "00:00:00");
  assert.equal(formatTime(-1), "--:--:--");
});

test("잘못된 날짜·시간이면 세션을 만들지 않고 본인에게만 안내한다", async () => {
  const sessions = newSessions();
  const badDate = await runCommand({ 날짜: "2026.02.30", 멤버: "tabi", 시간: "01:23:45" }, sessions);
  assert.equal(replyOf(badDate).ephemeral, true);
  assert.equal(replyOf(badDate).content, POV_MESSAGES.BAD_DATE_CALENDAR);

  const badFormat = await runCommand({ 날짜: "2026.12", 멤버: "tabi" }, sessions);
  assert.equal(replyOf(badFormat).content, POV_MESSAGES.BAD_DATE_FORMAT);

  const badCalendar = await runCommand({ 날짜: "2026-13-25", 멤버: "tabi" }, sessions);
  assert.equal(replyOf(badCalendar).content, POV_MESSAGES.BAD_DATE_CALENDAR, "모양은 맞고 달력에 없는 날");

  const badTime = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:60:00" }, sessions);
  assert.equal(replyOf(badTime).content, POV_MESSAGES.BAD_TIME_RANGE);

  const badTimeFormat = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "1:23" }, sessions);
  assert.equal(replyOf(badTimeFormat).content, POV_MESSAGES.BAD_TIME_FORMAT);

  const badEmoji = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01<:smile:123>32" }, sessions);
  assert.equal(replyOf(badEmoji).content, POV_MESSAGES.BAD_TIME_FORMAT, "숫자 이름 이모지가 아니면 형식 오류");

  const unknown = await runCommand({ 날짜: "2026.12.25", 멤버: "nobody" }, sessions);
  assert.equal(replyOf(unknown).content, POV_MESSAGES.UNKNOWN_MEMBER);

  const same = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 대상: "tabi" }, sessions);
  assert.equal(replyOf(same).content, POV_MESSAGES.SAME_MEMBER);

  const guildOnly = makeInteraction("command", { options: { 날짜: "2026.12.25", 멤버: "tabi" } }, { guildId: "" });
  await povCommand({ interaction: guildOnly, env: povEnv(), now: NOW, loadEvents: () => FIXTURES, sessions });
  assert.equal(replyOf(guildOnly).content, POV_MESSAGES.GUILD_ONLY);

  assert.equal(sessions.size(), 0);
});

// ---- 자정 넘김·날짜 조회 ----

test("자정을 넘긴 합방은 양일 검색에서 각각 한 번만 보인다", () => {
  assert.equal(kstDateKey("2026-12-28T23:00:00+09:00"), "2026.12.28");
  assert.equal(kstDateKey("2026-12-29T02:00:00+09:00"), "2026.12.29");
  assert.equal(kstDateKey("2026-12-28T15:30:00Z"), "2026.12.29", "UTC 입력도 한국 시간으로");

  const midnight = eventOf("demo-midnight");
  assert.equal(eventCoversDate(midnight, "2026.12.28"), true);
  assert.equal(eventCoversDate(midnight, "2026.12.29"), true);
  assert.equal(eventCoversDate(midnight, "2026.12.30"), false);
  assert.equal(eventCoversDate(midnight, "2026.12.27"), false);

  const day1 = findEventsOnDate(FIXTURES, "2026.12.28");
  const day2 = findEventsOnDate(FIXTURES, "2026.12.29");
  assert.deepEqual(day1.map((event) => event.eventId), ["demo-midnight"]);
  assert.deepEqual(day2.map((event) => event.eventId), ["demo-midnight"]);
  assert.equal(findEventsForMemberOnDate(FIXTURES, "2026.12.28", "tabi").length, 1);
  assert.equal(findEventsForMemberOnDate(FIXTURES, "2026.12.29", "tabi").length, 1);

  // 같은 eventId 가 두 번 들어가도 날짜 목록에는 한 번만
  const doubled = findEventsOnDate([midnight, { ...midnight }], "2026.12.29");
  assert.equal(doubled.length, 1);
});

test("자정 넘긴 날짜로도 /다른시점 이 결과를 찾는다", async () => {
  const sessions = newSessions();
  const nextDay = await runCommand({ 날짜: "2026.12.29", 멤버: "tabi", 시간: "00:10:00", 대상: "lize" }, sessions);
  assert.match(replyOf(nextDay).content, /타비 00:10:00 → 리제 00:05:00/);
  assert.deepEqual(linkUrls(replyOf(nextDay)), ["https://chzzk.naver.com/video/132?currentTime=300"]);

  const firstDay = await runCommand({ 날짜: "2026.12.28", 멤버: "tabi", 시간: "00:10:00", 대상: "lize" }, sessions);
  assert.match(replyOf(firstDay).content, /타비 00:10:00 → 리제 00:05:00/);
});

// ---- 정상 변환·역변환·10초 전 ----

test("정상 변환과 역변환이 정수 초로 돌아온다 (01:23:45 ↔ 01:08:45)", () => {
  const demo = eventOf("demo-1225");
  const forward = computeShift({ event: demo, sourceMember: "tabi", sourceSec: 5025, targetMember: "lize" });
  assert.equal(forward.targetSec, 4125);
  assert.equal(forward.targetTime, "01:08:45");
  assert.equal(forward.status, "verified");
  assert.equal(forward.statusLabel, "보정 완료");
  assert.equal(forward.link, "https://chzzk.naver.com/video/102?currentTime=4125");

  const backward = computeShift({ event: demo, sourceMember: "lize", sourceSec: 4125, targetMember: "tabi" });
  assert.equal(backward.targetSec, 5025);
  assert.equal(backward.targetTime, "01:23:45");
  assert.equal(backward.link, "https://chzzk.naver.com/video/101?currentTime=5025");

  // 기준점 그대로도 같은 장면으로 이어진다
  const atAnchor = computeShift({ event: demo, sourceMember: "tabi", sourceSec: 1800, targetMember: "lize" });
  assert.equal(atAnchor.targetSec, 900);
  assert.equal(atAnchor.targetTime, "00:15:00");
});

test("명령 한 번으로 결과를 보여 주고, [10초 전] 은 다시 계산한다", async () => {
  const sessions = newSessions();
  const first = await runCommand({ 날짜: "2026.12.25", 멤버: "타비", 시간: "01:23:45", 대상: "리제" }, sessions);
  const data = replyOf(first);
  assert.equal(data.ephemeral, true, "본인만 보기");
  assert.match(data.content, /^타비 01:23:45 → 리제 01:08:45/);
  assert.match(textOf(data), /같은 장면을 찾았어요\. 자동으로 이동하지 않으면 01:08:45부터 재생해 주세요\./);
  assert.match(textOf(data), /보정 상태: 보정 완료/);
  assert.match(textOf(data), /기준 영상: 아라하시 타비 · 01:23:45/);
  assert.match(textOf(data), /대상: 아카네 리제 · 01:08:45/);
  assert.deepEqual(linkUrls(data), ["https://chzzk.naver.com/video/102?currentTime=4125"]);

  const labels = buttonsOf(data).map((button) => button.label);
  assert.deepEqual(labels, ["리제 다시보기 열기", "10초 전", "시점 변경", "채널에 공유"]);
  for (const id of customIds(data)) {
    if (id) assert.equal(id.startsWith("pov:"), true, `모든 식별자는 pov: — ${id}`);
  }

  const sid = sessionIdOf(data, "back");
  const back = await runComponent(`pov:back:${sid}`, sessions);
  const nextData = updateOf(back);
  assert.ok(nextData, "결과 메시지를 그대로 고친다");
  assert.match(textOf(nextData), /타비 01:23:35 → 리제 01:08:35/);
  assert.deepEqual(linkUrls(nextData), ["https://chzzk.naver.com/video/102?currentTime=4115"]);
  assert.equal(sessions.get(sid, NOW).sourceSec, 5015);

  // 시점 변경 → 대상 선택 화면
  const change = await runComponent(`pov:change:${sid}`, sessions);
  const changeData = updateOf(change);
  const targetSelect = selectsOf(changeData).find((select) => select.custom_id === `pov:target:${sid}`);
  assert.ok(targetSelect);
  assert.deepEqual(targetSelect.options.map((option) => option.value), ["lize"]);
  assert.ok(buttonsOf(changeData).some((button) => button.custom_id === `pov:all:${sid}` && button.label === "전체 보기"));
  assert.equal(sessions.get(sid, NOW).targetMember, null);
});

test("[10초 전] 이 영상 시작보다 앞이면 거절한다", async () => {
  assert.equal(shiftBack(10), 0);
  assert.equal(shiftBack(9), null);
  assert.equal(shiftBack(5), null);
  assert.equal(shiftBack(null), null);

  const sessions = newSessions();
  const first = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "00:00:05", 대상: "lize" }, sessions);
  const sid = sessionIdOf(replyOf(first), "back");
  const tooEarly = await runComponent(`pov:back:${sid}`, sessions);
  assert.equal(replyOf(tooEarly).content, POV_MESSAGES.BACK_TOO_EARLY);
  assert.equal(replyOf(tooEarly).ephemeral, true);
  assert.equal(sessions.get(sid, NOW).sourceSec, 5, "시간은 그대로");

  // 경계: 00:00:10 에서 10초 전은 00:00:00
  const sessions2 = newSessions();
  const atTen = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "00:00:10", 대상: "lize" }, sessions2);
  const sid2 = sessionIdOf(replyOf(atTen), "back");
  const toZero = await runComponent(`pov:back:${sid2}`, sessions2);
  assert.ok(updateOf(toZero));
  assert.equal(sessions2.get(sid2, NOW).sourceSec, 0);
});

// ---- 시간 생략·주요 장면·입력 창 ----

test("시간을 생략하면 '어느 장면을 볼까요?' 와 장면·시간 입력을 보여 준다", async () => {
  const sessions = newSessions();
  const picker = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi" }, sessions);
  const data = replyOf(picker);
  assert.equal(data.ephemeral, true);
  assert.match(data.content, /^어느 장면을 볼까요\?/);
  const buttons = buttonsOf(data);
  const scene = buttons.find((button) => button.label === "게임 시작");
  assert.ok(scene, "등록된 주요 장면 버튼");
  assert.match(scene.custom_id, /^pov:scene:/);
  assert.ok(buttons.some((button) => button.label === "시간 입력" && /^pov:time:/.test(button.custom_id)));

  // 장면을 고르면 저장된 기준점으로 계산 → 다음은 대상 선택
  const sid = scene.custom_id.split(":")[2];
  const afterScene = await runComponent(scene.custom_id, sessions);
  assert.match(textOf(updateOf(afterScene)), /어느 멤버의 시점으로 볼까요/);
  const targetSelect = selectsOf(updateOf(afterScene)).find((select) => select.custom_id === `pov:target:${sid}`);
  assert.deepEqual(targetSelect.options.map((option) => option.value), ["lize"]);

  const chosen = await runComponent(`pov:target:${sid}`, sessions, { values: ["lize"] });
  assert.match(textOf(updateOf(chosen)), /타비 00:30:00 → 리제 00:15:00/);
  assert.deepEqual(linkUrls(updateOf(chosen)), ["https://chzzk.naver.com/video/102?currentTime=900"]);

  // 장면에 대상까지 이미 있으면 장면 클릭 한 번으로 결과
  const sessions2 = newSessions();
  const withTarget = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 대상: "lize" }, sessions2);
  const sceneButton = buttonsOf(replyOf(withTarget)).find((button) => button.label === "게임 시작");
  const direct = await runComponent(sceneButton.custom_id, sessions2);
  assert.match(textOf(updateOf(direct)), /타비 00:30:00 → 리제 00:15:00/);
  assert.match(textOf(updateOf(direct)), /보정 상태: 보정 완료/);
});

test("[시간 입력] 버튼은 바로 입력 창을 열고, 제출하면 검증 뒤 계산한다", async () => {
  const sessions = newSessions();
  const picker = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 대상: "lize" }, sessions);
  const timeButton = buttonsOf(replyOf(picker)).find((button) => button.label === "시간 입력");
  const sid = timeButton.custom_id.split(":")[2];

  const modalOpen = await runComponent(timeButton.custom_id, sessions);
  assert.equal(modalOpen.record.showModal.length, 1, "모달 열기");
  assert.equal(modalOpen.record.reply.length, 0);
  const modal = modalOpen.record.showModal[0].toJSON();
  assert.equal(modal.custom_id, `pov:time_modal:${sid}`);
  const input = modal.components[0].components[0];
  assert.equal(input.custom_id, "시간");
  assert.match(input.label, /HH:MM:SS/);
  assert.equal(input.min_length, 8);
  assert.equal(input.max_length, 64, "디스코드 이모지 토큰이 섞여 길어져도 받는다");

  const bad = await runModal(`pov:time_modal:${sid}`, "01:60:00", sessions);
  assert.equal(replyOf(bad).ephemeral, true);
  assert.equal(replyOf(bad).content, POV_MESSAGES.BAD_TIME_RANGE);
  assert.equal(sessions.get(sid, NOW).sourceSec, null, "잘못된 시간은 저장하지 않는다");

  const good = await runModal(`pov:time_modal:${sid}`, "01:23:45", sessions);
  assert.match(textOf(updateOf(good)), /타비 01:23:45 → 리제 01:08:45/);
  assert.deepEqual(linkUrls(updateOf(good)), ["https://chzzk.naver.com/video/102?currentTime=4125"]);

  // 디스코드가 `:22:` 를 서버 이모지로 바꿔 보낸 값을 입력 창에 넣어도 같은 결과
  const emojiModal = await runModal(`pov:time_modal:${sid}`, "01<:22:1445450752121114725>32", sessions);
  assert.match(textOf(updateOf(emojiModal)), /타비 01:22:32 → 리제 01:07:32/);
  assert.deepEqual(linkUrls(updateOf(emojiModal)), ["https://chzzk.naver.com/video/102?currentTime=4052"]);
});

test("서버 이모지에 :22: 가 먹힌 시간으로 /다른시점 을 실행해도 결과를 돌려준다", async () => {
  const sessions = newSessions();
  const emojiTime = await runCommand(
    { 날짜: "2026.12.25", 멤버: "tabi", 시간: "01<:22:1445450752121114725>32", 대상: "lize" },
    sessions
  );
  assert.match(textOf(replyOf(emojiTime)), /타비 01:22:32 → 리제 01:07:32/);
  assert.deepEqual(linkUrls(replyOf(emojiTime)), ["https://chzzk.naver.com/video/102?currentTime=4052"]);
  assert.equal(sessions.size(), 1);
});

test("같은 날 합방이 여러 개면 먼저 제목·날짜·시각·참가자로 고르게 한다", async () => {
  const sessions = newSessions();
  const picker = await runCommand({ 날짜: "2026.12.20", 멤버: "tabi", 시간: "01:00:00" }, sessions);
  const data = replyOf(picker);
  const select = selectsOf(data).find((candidate) => /^pov:event:/.test(candidate.custom_id));
  assert.ok(select, "합방 선택 상자");
  assert.deepEqual(select.options.map((option) => option.value), ["demo-1220-a", "demo-1220-b"]);
  assert.equal(select.options[0].label, "테스트 합방 A");
  assert.match(select.options[0].description, /2026\.12\.20 19:00~21:00 · 타비, 리제/);
  assert.match(select.options[1].description, /타비, 히나/);
  const sid = select.custom_id.split(":")[2];
  assert.equal(sessions.get(sid, NOW).eventId, null);

  const chosen = await runComponent(select.custom_id, sessions, { values: ["demo-1220-a"] });
  assert.match(textOf(updateOf(chosen)), /어느 멤버의 시점으로 볼까요/);
  const targetSelect = selectsOf(updateOf(chosen)).find((candidate) => candidate.custom_id === `pov:target:${sid}`);
  assert.deepEqual(targetSelect.options.map((option) => option.value), ["lize"]);

  const result = await runComponent(`pov:target:${sid}`, sessions, { values: ["lize"] });
  assert.match(textOf(updateOf(result)), /타비 01:00:00 → 리제 00:55:00/);
  assert.deepEqual(linkUrls(updateOf(result)), ["https://chzzk.naver.com/video/112?currentTime=3300"]);
});

// ---- 경계값 ----

test("경계값 — 00:15:00 은 00:00:00, 00:14:59 는 구간 없음, 영상 길이와 같은 초도 거절", () => {
  const demo = eventOf("demo-1225");
  const zero = computeShift({ event: demo, sourceMember: "tabi", sourceSec: 900, targetMember: "lize" });
  assert.equal(zero.targetSec, 0);
  assert.equal(zero.targetTime, "00:00:00");
  assert.equal(zero.link, "https://chzzk.naver.com/video/102?currentTime=0");

  const under = computeShift({ event: demo, sourceMember: "tabi", sourceSec: 899, targetMember: "lize" });
  assert.equal(under.targetSec, null);
  assert.equal(under.ok, false);
  assert.equal(under.reason, "out_of_range");
  assert.equal(under.link, null);

  const atEnd = computeShift({ event: demo, sourceMember: "tabi", sourceSec: 9000, targetMember: "lize" });
  assert.equal(atEnd.targetSec, null);
  assert.equal(atEnd.reason, "out_of_range");

  const boundary = eventOf("demo-boundary");
  assert.equal(computeShift({ event: boundary, sourceMember: "tabi", sourceSec: 900, targetMember: "lize" }).targetSec, 0);
  assert.equal(computeShift({ event: boundary, sourceMember: "tabi", sourceSec: 1900, targetMember: "lize" }).reason, "out_of_range");
  assert.equal(computeShift({ event: boundary, sourceMember: "tabi", sourceSec: 3600, targetMember: "lize" }).reason, "out_of_range");
});

test("경계 밖이면 '해당 구간 없음' 만 보여 주고 링크·공유 버튼을 만들지 않는다", async () => {
  const sessions = newSessions();
  const under = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "00:14:59", 대상: "lize" }, sessions);
  assert.match(replyOf(under).content, /타비 00:14:59 → 리제 해당 구간 없음/);
  assert.match(textOf(replyOf(under)), /해당 구간 없음/);
  assert.deepEqual(linkUrls(replyOf(under)), []);
  assert.equal(buttonsOf(replyOf(under)).some((button) => button.label === "채널에 공유"), false);

  const atEnd = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "02:30:00", 대상: "lize" }, sessions);
  assert.match(textOf(replyOf(atEnd)), /해당 구간 없음/);
  assert.deepEqual(linkUrls(replyOf(atEnd)), []);

  const upper = await runCommand({ 날짜: "2026.12.26", 멤버: "tabi", 시간: "00:31:40", 대상: "lize" }, sessions);
  assert.match(textOf(replyOf(upper)), /해당 구간 없음/);
  assert.deepEqual(linkUrls(replyOf(upper)), []);

  const edge = await runCommand({ 날짜: "2026.12.26", 멤버: "tabi", 시간: "00:15:00", 대상: "lize" }, sessions);
  assert.match(textOf(replyOf(edge)), /타비 00:15:00 → 리제 00:00:00/);
  assert.deepEqual(linkUrls(replyOf(edge)), ["https://chzzk.naver.com/video/302?currentTime=0"]);
});

// ---- 예외 처리: 비공개·삭제·미참여·분할 누락·보정 상태 ----

test("예외 대상은 링크를 만들지 않는다 — 비공개·삭제·미참여·누락 구간·보정 대기 (예상 시점은 링크 있음)", () => {
  const edge = eventOf("demo-edge");

  const normal = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 900, targetMember: "lize", part: 1 });
  assert.equal(normal.targetSec, 600);
  assert.equal(normal.link, "https://chzzk.naver.com/video/211?currentTime=600");

  const deleted = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 900, targetMember: "hina", part: 1 });
  assert.equal(deleted.reason, "deleted");
  assert.equal(deleted.link, null);

  const priv = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 900, targetMember: "mashiro", part: 1 });
  assert.equal(priv.reason, "private");
  assert.equal(priv.link, null);

  // 예상 시점(estimated)도 공개 영상이면 링크를 만든다
  const estimated = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 900, targetMember: "nana", part: 1 });
  assert.equal(estimated.status, "estimated");
  assert.equal(estimated.statusLabel, "예상 시점");
  assert.equal(estimated.targetSec, 800);
  assert.equal(estimated.link, "https://chzzk.naver.com/video/241?currentTime=800");
  assert.equal(estimated.reason, null);

  // 예상 시점이라도 비공개·삭제·보정 대기·영상 ID 없음이면 링크를 만들지 않는다
  const combo = {
    eventId: "test-combo",
    title: "조회 조합",
    start: "2026-12-25T20:00:00+09:00",
    end: "2026-12-25T22:00:00+09:00",
    views: [
      { member: "tabi", videoId: "501", anchor: 0, duration: 3600, published: true, status: "verified" },
      { member: "lize", videoId: "502", anchor: 0, duration: 3600, published: false, status: "estimated" },
      { member: "nana", videoId: "503", anchor: 0, duration: 3600, published: true, status: "estimated", deleted: true },
      { member: "rin", videoId: "504", anchor: 0, duration: 3600, published: true, status: "pending" },
      { member: "riko", videoId: "", anchor: 0, duration: 3600, published: true, status: "estimated" },
    ],
  };
  const estimatedPrivate = computeShift({ event: combo, sourceMember: "tabi", sourceSec: 100, targetMember: "lize" });
  assert.equal(estimatedPrivate.status, "estimated");
  assert.equal(estimatedPrivate.targetSec, 100);
  assert.equal(estimatedPrivate.reason, "private");
  assert.equal(estimatedPrivate.link, null);
  const estimatedDeleted = computeShift({ event: combo, sourceMember: "tabi", sourceSec: 100, targetMember: "nana" });
  assert.equal(estimatedDeleted.reason, "deleted");
  assert.equal(estimatedDeleted.link, null);
  const pendingWithId = computeShift({ event: combo, sourceMember: "tabi", sourceSec: 100, targetMember: "rin" });
  assert.equal(pendingWithId.reason, "pending");
  assert.equal(pendingWithId.link, null);
  const noVideo = computeShift({ event: combo, sourceMember: "tabi", sourceSec: 100, targetMember: "riko" });
  assert.equal(noVideo.reason, "no_video");
  assert.equal(noVideo.link, null);

  const pending = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 900, targetMember: "rin", part: 1 });
  assert.equal(pending.reason, "pending");
  assert.equal(pending.targetSec, null);
  assert.equal(pending.statusLabel, "보정 대기");
  assert.equal(pending.link, null);

  const stranger = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 900, targetMember: "yuni", part: 1 });
  assert.equal(stranger.reason, "not_participant");
  assert.equal(stranger.targetSec, null);
  assert.equal(stranger.link, null);

  // 분할 영상: 같은 회차 안에서만. 리제는 1회차만 등록돼 있어 2회차는 구간 없음
  const part2 = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 300, targetMember: "lize", part: 2 });
  assert.equal(part2.reason, "missing_segment");
  assert.equal(part2.targetSec, null);
  assert.equal(part2.link, null);

  const part2Self = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 300, targetMember: "riko", part: 2 });
  assert.equal(part2Self.reason, "missing_segment");
  assert.equal(part2Self.link, null);

  // 같은 시간이라도 1회차로 보면 연결된다
  const part1 = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 900, targetMember: "riko", part: 1 });
  assert.equal(part1.targetSec, 600);
  assert.equal(part1.link, "https://chzzk.naver.com/video/261?currentTime=600");
});

test("결과 화면 — 예외 대상은 링크·공유를 만들지 않고, 예상 시점은 링크와 안내 문구를 붙인다", async () => {
  const sessions = newSessions();
  for (const [target, pattern] of [
    ["hina", /삭제돼 링크를 만들지 않았어요/],
    ["mashiro", /비공개라 링크를 만들지 않았어요/],
    ["rin", /아직 보정 전이에요/],
    ["yuni", /참여하지 않았어요/],
  ]) {
    const result = await runCommand({ 날짜: "2026.12.24", 멤버: "tabi", 시간: "00:15:00", 대상: target }, sessions);
    const data = replyOf(result);
    assert.equal(data.ephemeral, true);
    assert.match(textOf(data), pattern, target);
    assert.deepEqual(linkUrls(data), [], `${target} 링크 없음`);
    assert.equal(buttonsOf(data).some((button) => button.label === "채널에 공유"), false);
  }

  // 예상 시점 — 링크 버튼에 '(예상)'을 붙이고 첫 프레임 기준 안내를 함께 보여 준다
  const estimated = await runCommand({ 날짜: "2026.12.24", 멤버: "tabi", 시간: "00:15:00", 대상: "nana" }, sessions);
  const estimatedData = replyOf(estimated);
  assert.match(textOf(estimatedData), /보정 상태: 예상 시점/);
  assert.match(textOf(estimatedData), /나나 00:13:20/);
  assert.ok(textOf(estimatedData).includes(ESTIMATED_NOTE), "첫 프레임 기준 예상 시점 안내");
  assert.deepEqual(linkUrls(estimatedData), ["https://chzzk.naver.com/video/441?currentTime=800"]);
  const estimatedButton = buttonsOf(estimatedData).find((button) => button.style === 5);
  assert.equal(estimatedButton.label, "나나 다시보기 (예상)");
  assert.ok(buttonsOf(estimatedData).some((button) => button.label === "채널에 공유"), "예상 시점도 공유 가능");

  const pending = await runCommand({ 날짜: "2026.12.24", 멤버: "tabi", 시간: "00:15:00", 대상: "rin" }, sessions);
  assert.match(textOf(replyOf(pending)), /보정 상태: 보정 대기/);
  assert.deepEqual(linkUrls(replyOf(pending)), []);
});

test("보정 완료(verified) 결과에는 예상 시점 안내를 붙이지 않는다", async () => {
  const sessions = newSessions();
  const verified = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }, sessions);
  const data = replyOf(verified);
  assert.equal(textOf(data).includes(ESTIMATED_NOTE), false, "verified 는 안내 없음");
  assert.match(textOf(data), /같은 장면을 찾았어요/);
  assert.equal(buttonsOf(data).find((button) => button.style === 5).label, "리제 다시보기 열기");
  assert.deepEqual(linkUrls(data), ["https://chzzk.naver.com/video/102?currentTime=4125"]);

  const payload = buildSharePayload({ event: eventOf("demo-1225"), session: sessions.get(sessionIdOf(data, "back"), NOW) });
  assert.equal(JSON.stringify(payload).includes(ESTIMATED_NOTE), false);
  assert.match(payload.embeds[0].description, /같은 장면을 찾았어요/);
});

test("실제 합방(예상 시점) 결과 — 링크 버튼 '(예상)'·안내 문구·공유 메시지까지 같은 규칙", async () => {
  const sessions = newSessions();
  // 실제 목록이 보정된 뒤에도 예상 시점 안내를 별도로 검사한다.
  const estimated = structuredClone(REAL);
  const nine = estimated.find((event) => event.eventId === "2026-12-25-lize-tabi-shibuki-rin-nana-riko-toa-rang-mary");
  for (const view of nine.views) view.status = "estimated";
  const tabi = nine.views.find((view) => view.member === "tabi");
  const lize = nine.views.find((view) => view.member === "lize");
  const sourceSec = tabi.anchor + 600;
  const expectedTarget = lize.anchor + (sourceSec - tabi.anchor);

  const result = await runCommand(
    { 날짜: "2026.12.25", 멤버: "tabi", 시간: formatTime(sourceSec), 대상: "lize" },
    sessions,
    { loadEvents: () => estimated, env: { POV_FIXTURE: "0" } }
  );
  const data = replyOf(result);
  const text = textOf(data);
  assert.match(text, new RegExp(`타비 ${formatTime(sourceSec)} → 리제 ${formatTime(expectedTarget)}`));
  assert.ok(text.includes(ESTIMATED_NOTE), "예상 시점 안내");
  assert.match(text, /보정 상태: 예상 시점/);
  assert.deepEqual(linkUrls(data), [`https://chzzk.naver.com/video/${lize.videoId}?currentTime=${expectedTarget}`]);
  assert.equal(buttonsOf(data).find((button) => button.style === 5).label, "리제 다시보기 (예상)");

  // 공유 메시지에도 예상 시점 안내가 함께 실린다
  const sid = sessionIdOf(data, "back");
  const channel = fakeChannel();
  const shared = await runComponent(`pov:share:${sid}`, sessions, { channel, loadEvents: () => estimated, env: { POV_FIXTURE: "0" } });
  assert.equal(replyOf(shared).content, POV_MESSAGES.SHARED);
  assert.equal(channel.sent.length, 1);
  const posted = channel.sent[0];
  assert.ok(posted.embeds[0].description.includes(ESTIMATED_NOTE), "공유 메시지 안내");
  assert.deepEqual(posted.components[0].components.map((button) => button.label), ["리제 다시보기 (예상)"]);
  assert.deepEqual(posted.components[0].components.map((button) => button.url), [
    `https://chzzk.naver.com/video/${lize.videoId}?currentTime=${expectedTarget}`,
  ]);
});

test("분할 영상은 회차를 고르게 하고, 고른 회차 안에서만 계산한다", async () => {
  const sessions = newSessions();
  const picker = await runCommand({ 날짜: "2026.12.27", 멤버: "tabi" }, sessions);
  const partSelect = selectsOf(replyOf(picker)).find((select) => /^pov:part:/.test(select.custom_id));
  assert.ok(partSelect, "회차 선택 상자");
  assert.deepEqual(partSelect.options.map((option) => option.value), ["1", "2"]);
  assert.match(partSelect.options[0].label, /1회차 · 00:00:00~00:29:59/);
  assert.equal(partSelect.options[1].description, "보정 완료");
  const sid = partSelect.custom_id.split(":")[2];

  const afterPart = await runComponent(partSelect.custom_id, sessions, { values: ["2"] });
  assert.match(updateOf(afterPart).content, /어느 장면을 볼까요\?/);
  assert.equal(sessions.get(sid, NOW).part, 2);

  const sceneButton = buttonsOf(updateOf(afterPart)).find((button) => button.label === "게임 시작");
  const toTarget = await runComponent(sceneButton.custom_id, sessions);
  const targetSelect = selectsOf(updateOf(toTarget)).find((select) => select.custom_id === `pov:target:${sid}`);
  assert.ok(targetSelect.options.some((option) => option.value === "lize"));
  // 2회차 기준점 00:05:00 이 저장된다
  assert.equal(sessions.get(sid, NOW).sourceSec, 300);

  const lize = await runComponent(`pov:target:${sid}`, sessions, { values: ["lize"] });
  assert.match(textOf(updateOf(lize)), /해당 구간 없음/);
  assert.deepEqual(linkUrls(updateOf(lize)), []);

  // 1회차를 고르면 같은 장면이 이어진다
  const sessions1 = newSessions();
  const picker1 = await runCommand({ 날짜: "2026.12.27", 멤버: "tabi", 시간: "00:15:00" }, sessions1);
  const partSelect1 = selectsOf(replyOf(picker1)).find((select) => /^pov:part:/.test(select.custom_id));
  const sid1 = partSelect1.custom_id.split(":")[2];
  const afterPart1 = await runComponent(partSelect1.custom_id, sessions1, { values: ["1"] });
  const target1 = selectsOf(updateOf(afterPart1)).find((select) => select.custom_id === `pov:target:${sid1}`);
  const result1 = await runComponent(target1.custom_id, sessions1, { values: ["lize"] });
  assert.match(textOf(updateOf(result1)), /타비 00:15:00 → 리제 00:10:00/);
  assert.deepEqual(linkUrls(updateOf(result1)), ["https://chzzk.naver.com/video/211?currentTime=600"]);
});

// ---- 전체 보기 ----

test("'전체 보기' 는 참여 멤버별 재생 시간·상태를 한 번에 보여 준다", async () => {
  const sessions = newSessions();
  const first = await runCommand({ 날짜: "2026.12.24", 멤버: "tabi", 시간: "00:15:00" }, sessions);
  const targetSelect = selectsOf(replyOf(first)).find((select) => /^pov:target:/.test(select.custom_id));
  assert.ok(targetSelect);
  const sid = sessionIdOf(replyOf(first), "target");
  const all = await runComponent(`pov:all:${sid}`, sessions);
  const text = textOf(updateOf(all));
  assert.match(text, /리제 — 00:10:00 \(보정 완료\)/);
  assert.match(text, /히나 — 00:11:40 \(삭제됨\)/);
  assert.match(text, /마시로 — 00:13:20 \(비공개\)/);
  assert.match(text, /나나 — 00:13:20 \(예상 시점\)/);
  assert.match(text, /린 — 보정 대기/);

  const urls = linkUrls(updateOf(all));
  assert.deepEqual(urls, [
    "https://chzzk.naver.com/video/411?currentTime=600",
    "https://chzzk.naver.com/video/441?currentTime=800",
  ]);
  assert.ok(textOf(updateOf(all)).includes(ESTIMATED_NOTE), "예상 시점이 섞여 있으면 안내를 붙인다");
  const allLabels = buttonsOf(updateOf(all)).filter((button) => button.style === 5).map((button) => button.label);
  assert.deepEqual(allLabels, ["리제 다시보기", "나나 다시보기 (예상)"]);
  assert.equal(sessions.get(sid, NOW).targetMember, "all");

  // 전체 보기에서도 10초 전은 전부 다시 계산
  const back = await runComponent(`pov:back:${sid}`, sessions);
  assert.match(textOf(updateOf(back)), /리제 — 00:09:50 \(보정 완료\)/);
  assert.match(textOf(updateOf(back)), /히나 — 00:11:30 \(삭제됨\)/);
  assert.deepEqual(linkUrls(updateOf(back)), [
    "https://chzzk.naver.com/video/411?currentTime=590",
    "https://chzzk.naver.com/video/441?currentTime=790",
  ]);
});

// ---- 공유 ----

test("기본은 비공개 — [채널에 공유] 를 누른 경우에만 공개 메시지를 한 번 보낸다", async () => {
  const sessions = newSessions();
  const first = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }, sessions);
  const sid = sessionIdOf(replyOf(first), "back");
  assert.equal(sessions.get(sid, NOW).shared, false);

  const channel = fakeChannel();
  const shared = await runComponent(`pov:share:${sid}`, sessions, { channel });
  const reply = replyOf(shared);
  assert.equal(reply.ephemeral, true);
  assert.equal(reply.content, POV_MESSAGES.SHARED);
  assert.equal(channel.sent.length, 1);
  const posted = channel.sent[0];
  assert.match(posted.content, /타비 01:23:45 → 리제 01:08:45/);
  assert.match(posted.embeds[0].description, /01:08:45/);
  assert.deepEqual(posted.components[0].components.map((component) => component.url), [
    "https://chzzk.naver.com/video/102?currentTime=4125",
  ]);
  assert.equal(posted.allowedMentions.parse.length, 0);
  assert.equal(sessions.get(sid, NOW).shared, true);

  // 같은 세션에서 다시 누르면 막는다
  const again = await runComponent(`pov:share:${sid}`, sessions, { channel });
  assert.equal(replyOf(again).content, POV_MESSAGES.ALREADY_SHARED);
  assert.equal(channel.sent.length, 1, "두 번째는 올리지 않는다");
});

test("공유가 막히면 결과는 그대로 두고 본인에게만 사유를 알린다 — 권한 없음·일시 오류·공개 결과 없음", async () => {
  const sessions = newSessions();
  const first = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }, sessions);
  const sid = sessionIdOf(replyOf(first), "back");

  const deniedChannel = fakeChannel({ fail: Object.assign(new Error("Missing Permissions"), { status: 403, code: 50013 }) });
  const denied = await runComponent(`pov:share:${sid}`, sessions, { channel: deniedChannel });
  assert.equal(replyOf(denied).ephemeral, true);
  assert.equal(replyOf(denied).content, POV_MESSAGES.SHARE_FORBIDDEN);
  assert.equal(deniedChannel.sent.length, 0);
  assert.equal(sessions.get(sid, NOW).shared, false, "실패하면 다시 시도할 수 있다");

  const brokenChannel = fakeChannel({ fail: new Error("network") });
  const broken = await runComponent(`pov:share:${sid}`, sessions, { channel: brokenChannel });
  assert.equal(replyOf(broken).content, POV_MESSAGES.SHARE_FAILED);
  assert.equal(sessions.get(sid, NOW).shared, false);

  // 채널을 못 찾아도 안내만 하고 세션은 다시 공유 가능 상태로 둔다
  const noChannel = await runComponent(`pov:share:${sid}`, sessions, { channel: null });
  assert.equal(replyOf(noChannel).content, POV_MESSAGES.SHARE_FAILED);
  assert.equal(sessions.get(sid, NOW).shared, false);

  // 공개 결과가 없는 대상(비공개)은 공유 자체를 막는다
  const privateSessions = newSessions();
  const privateStart = await runCommand({ 날짜: "2026.12.24", 멤버: "tabi", 시간: "00:15:00", 대상: "mashiro" }, privateSessions);
  const sid2 = sessionIdOf(replyOf(privateStart), "back");
  const forbiddenChannel = fakeChannel({ fail: new Error("부르면 안 됨") });
  const noShare = await runComponent(`pov:share:${sid2}`, privateSessions, { channel: forbiddenChannel });
  assert.equal(replyOf(noShare).content, POV_MESSAGES.NOTHING_TO_SHARE);
  assert.equal(forbiddenChannel.sent.length, 0);
  assert.equal(
    buildSharePayload({ event: eventOf("demo-exceptions"), session: privateSessions.get(sid2, NOW) }),
    null
  );
});

test("공유 메시지에는 공개된 다시보기 링크만 실리고, 예상 시점에는 첫 프레임 기준 안내가 붙는다", () => {
  const edge = eventOf("demo-edge");
  const payload = buildSharePayload({
    event: edge,
    session: { id: "s1", sourceMember: "tabi", sourceSec: 900, part: 1, targetMember: "all" },
  });
  assert.ok(payload);
  const text = JSON.stringify(payload);
  assert.equal(text.includes("231"), false, "비공개 영상 ID 없음");
  assert.equal(text.includes("221"), false, "삭제 영상 ID 없음");
  assert.equal(text.includes("251"), false, "보정 대기 영상 ID 없음");
  assert.equal(text.includes("https://chzzk.naver.com/video/241?currentTime=800"), true, "예상 시점 링크는 실린다");
  assert.match(payload.embeds[0].description, /리제 — 00:10:00/);
  assert.match(payload.embeds[0].description, /나나 — 00:13:20 \(예상 시점\)/);
  assert.ok(payload.embeds[0].description.includes(ESTIMATED_NOTE), "예상 시점 안내");
  const postedButtons = payload.components.flatMap((row) => row.components);
  assert.deepEqual(postedButtons.map((button) => button.label), ["리제 다시보기", "리코 다시보기", "나나 다시보기 (예상)"]);

  // 전체 보기도 공개된 링크만 실린다 (검수 완료 + 예상 시점)
  const all = computeAllTargets({ event: edge, sourceMember: "tabi", sourceSec: 900, part: 1 });
  assert.deepEqual(
    all.filter((result) => result.link).map((result) => result.targetMember),
    ["lize", "riko", "nana"]
  );
});

// ---- 권한·세션 만료·조회 실패 구분 ----

test("다른 사람이 버튼을 누르면 막고 세션은 건드리지 않는다", async () => {
  const sessions = newSessions();
  const first = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }, sessions);
  const sid = sessionIdOf(replyOf(first), "back");
  const before = JSON.stringify(sessions.get(sid, NOW));

  for (const customId of [`pov:back:${sid}`, `pov:change:${sid}`, `pov:share:${sid}`, `pov:all:${sid}`]) {
    const blocked = await runComponent(customId, sessions, { userId: OTHER.id });
    assert.equal(replyOf(blocked).ephemeral, true);
    assert.equal(replyOf(blocked).content, POV_MESSAGES.NOT_YOURS);
  }
  const blockedModal = await runModal(`pov:time_modal:${sid}`, "01:23:45", sessions, { userId: OTHER.id });
  assert.equal(replyOf(blockedModal).content, POV_MESSAGES.NOT_YOURS);
  const blockedPick = await runComponent(`pov:time:${sid}`, sessions, { userId: OTHER.id });
  assert.equal(replyOf(blockedPick).content, POV_MESSAGES.NOT_YOURS);

  assert.equal(JSON.stringify(sessions.get(sid, NOW)), before, "세션 변경 없음");
});

test("만료되거나 없는 요청은 다시 실행하라고 안내한다", async () => {
  const sessions = newSessions();
  const first = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }, sessions);
  const sid = sessionIdOf(replyOf(first), "back");

  const expired = await runComponent(`pov:back:${sid}`, sessions, { now: NOW + 900 * 1000 + 1 });
  assert.equal(replyOf(expired).content, POV_MESSAGES.EXPIRED);
  assert.equal(sessions.size(), 0, "만료된 세션은 바로 지운다");

  const missing = await runComponent("pov:back:deadbeef", sessions);
  assert.equal(replyOf(missing).content, POV_MESSAGES.EXPIRED);

  const sessions2 = newSessions();
  const second = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }, sessions2);
  const sid2 = sessionIdOf(replyOf(second), "back");
  const unknownAction = await runComponent(`pov:unknown:${sid2}`, sessions2);
  assert.equal(replyOf(unknownAction).content, POV_MESSAGES.NOT_FOUND);

  const wrongModal = await runModal("pov:other_modal:abc", "01:23:45", sessions2);
  assert.equal(replyOf(wrongModal).content, POV_MESSAGES.NOT_FOUND);
});

test("세션 저장소 — 15분이 지나면 get 이 null 이 되고 sweep 이 지운 세션 수를 돌려준다", () => {
  assert.equal(POV_SESSION_TTL_MS, 900 * 1000);
  const store = createPovSessionStore({ autoSweep: false });
  store.save({ id: "a", expiresAt: NOW + 900 * 1000 });
  store.save({ id: "b", expiresAt: NOW + 1000 });
  assert.equal(store.size(), 2);
  assert.equal(store.get("a", NOW + 899 * 1000).id, "a");
  assert.equal(store.get("b", NOW + 1000), null, "만료 시각과 같으면 만료");
  assert.equal(store.size(), 1);
  assert.equal(store.get("a", NOW + 900 * 1000), null);
  assert.equal(store.size(), 0);

  store.save({ id: "live", expiresAt: NOW + 5000 });
  store.save({ id: "old1", expiresAt: NOW + 1000 });
  store.save({ id: "old2", expiresAt: NOW + 2000 });
  assert.equal(store.sweep(NOW + 3000), 2);
  assert.equal(store.size(), 1);
  assert.equal(store.remove("live"), true);
  assert.equal(store.size(), 0);

  // 자동 정리가 꺼져 있어도 start()/stop() 으로 켜고 끌 수 있다
  store.start();
  store.stop();
  store.clear();
});

test("세션 저장소 — 세션마다 만료 시각이 붙고 기본 저장소는 쓰이지 않는다", () => {
  const store = createPovSessionStore({ autoSweep: false });
  store.save({ id: "fresh" });
  assert.equal(store.get("fresh", Date.now()).id, "fresh");
  const second = createPovSessionStore({ autoSweep: false });
  assert.equal(second.get("fresh"), null, "저장소끼리 섞이지 않는다");
});

test("자료가 없는 경우와 조회 실패를 구분한다", async () => {
  const sessions = newSessions();
  const none = await runCommand({ 날짜: "2026.12.01", 멤버: "tabi", 시간: "00:10:00" }, sessions);
  assert.equal(replyOf(none).content, POV_MESSAGES.NO_EVENT);
  assert.equal(replyOf(none).ephemeral, true);

  const failed = await runCommand(
    { 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45" },
    sessions,
    {
      loadEvents: () => {
        throw new Error("lookup failed");
      },
    }
  );
  assert.equal(replyOf(failed).content, POV_MESSAGES.LOOKUP_ERROR);
  assert.notEqual(replyOf(failed).content, POV_MESSAGES.NO_EVENT);

  // 버튼 처리 중 조회 실패도 같은 안내
  const first = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }, sessions);
  const sid = sessionIdOf(replyOf(first), "back");
  const buttonFailed = await runComponent(`pov:back:${sid}`, sessions, {
    loadEvents: () => {
      throw new Error("lookup failed");
    },
  });
  assert.equal(replyOf(buttonFailed).content, POV_MESSAGES.LOOKUP_ERROR);

  // 입력 창 처리 중 조회 실패
  const modalFailed = await runModal(`pov:time_modal:${sid}`, "01:23:45", sessions, {
    loadEvents: () => {
      throw new Error("lookup failed");
    },
  });
  assert.equal(replyOf(modalFailed).content, POV_MESSAGES.LOOKUP_ERROR);
});

test("참여하지 않은 멤버의 선택과 없는 장면은 거절한다", async () => {
  const sessions = newSessions();
  const first = await runCommand({ 날짜: "2026.12.24", 멤버: "tabi", 시간: "00:15:00" }, sessions);
  const sid = sessionIdOf(replyOf(first), "target");

  const stranger = await runComponent(`pov:target:${sid}`, sessions, { values: ["yuni"] });
  assert.equal(replyOf(stranger).content, POV_MESSAGES.NOT_PARTICIPANT);
  assert.equal(sessions.get(sid, NOW).targetMember, null);

  const self = await runComponent(`pov:target:${sid}`, sessions, { values: ["tabi"] });
  assert.equal(replyOf(self).content, POV_MESSAGES.NOT_PARTICIPANT);

  const badScene = await runComponent(`pov:scene:${sid}:99`, sessions);
  assert.equal(replyOf(badScene).content, POV_MESSAGES.NOT_FOUND);

  const badEvent = await runComponent(`pov:event:${sid}`, sessions, { values: ["demo-없는합방"] });
  assert.equal(replyOf(badEvent).content, POV_MESSAGES.NOT_FOUND);

  const badPart = await runComponent(`pov:part:${sid}`, sessions, { values: ["9"] });
  assert.equal(replyOf(badPart).content, POV_MESSAGES.NOT_FOUND);
});

test("partsOf·상태 라벨 같은 순수 도우미가 그대로 동작한다", () => {
  const view = {
    member: "tabi",
    segments: [
      { part: 1, videoId: "201", anchor: 600, duration: 1800, published: true, status: "verified" },
      { part: 2, videoId: "202", anchor: 300, duration: 1800, published: false, status: "estimated" },
    ],
  };
  const parts = partsOf(view);
  assert.equal(parts.length, 2);
  assert.equal(parts[0].part, 1);
  assert.equal(parts[1].published, false);
  assert.equal(parts[1].status, "estimated");
  assert.deepEqual(partsOf(view), parts);
  assert.equal(STATUS_LABELS.verified, "보정 완료");
  assert.equal(STATUS_LABELS.estimated, "예상 시점");
  assert.equal(STATUS_LABELS.pending, "보정 대기");
  assert.equal(partsOf(null).length, 0);
  assert.equal(partsOf({ member: "lize", videoId: "102", anchor: 900, duration: 8100, published: true, status: "verified" })[0].part, 1);
});

// ---- 디스코드 상한·유연한 날짜·예시 데이터 격리·당일 여러 합방 ----

/** 디스코드 메시지/컴포넌트 상한을 한 번에 검사합니다. */
function assertDiscordLimits(payload, label = "payload") {
  const data = payload || {};
  if (data.content != null) assert.ok(String(data.content).length <= 2000, `${label} content 2000자`);
  const embeds = data.embeds || [];
  assert.ok(embeds.length <= 10, `${label} embed 10개`);
  let embedTotal = 0;
  for (const embed of embeds) {
    if (embed.title != null) assert.ok(String(embed.title).length <= 256, `${label} embed title 256자`);
    if (embed.description != null) assert.ok(String(embed.description).length <= 4096, `${label} embed description 4096자`);
    const fields = embed.fields || [];
    assert.ok(fields.length <= 25, `${label} embed field 25개`);
    for (const field of fields) {
      assert.ok(String(field.name || "").length > 0 && String(field.name).length <= 256, `${label} field name`);
      assert.ok(String(field.value || "").length <= 1024, `${label} field value 1024자`);
    }
    if (embed.footer && embed.footer.text != null) assert.ok(String(embed.footer.text).length <= 2048, `${label} footer`);
    embedTotal += String(embed.title || "").length + String(embed.description || "").length;
    for (const field of fields) embedTotal += String(field.name || "").length + String(field.value || "").length;
    if (embed.footer) embedTotal += String(embed.footer.text || "").length;
  }
  assert.ok(embedTotal <= 6000, `${label} embed 전체 6000자`);
  const rows = data.components || [];
  assert.ok(rows.length <= 5, `${label} ActionRow 5줄`);
  for (const row of rows) {
    assert.equal(row.type, 1, `${label} ActionRow 타입`);
    const components = row.components || [];
    assert.ok(components.length >= 1 && components.length <= 5, `${label} 한 줄에 1~5개`);
    for (const component of components) {
      if (component.type === 2) {
        assert.ok(String(component.label || "").length > 0 && String(component.label).length <= 80, `${label} 버튼 label 80자: ${component.label}`);
        if (component.custom_id) assert.ok(String(component.custom_id).length <= 100, `${label} custom_id 100자`);
        if (component.style === 5) assert.match(String(component.url), /^https:\/\/chzzk\.naver\.com\/video\/\d+\?currentTime=\d+$/, `${label} 링크 URL`);
      } else if (component.type === 3) {
        assert.ok(String(component.custom_id || "").length <= 100);
        assert.ok(String(component.placeholder || "").length <= 150);
        const options = component.options || [];
        assert.ok(options.length >= 1 && options.length <= 25, `${label} 선택 상자 25개`);
        for (const option of options) {
          assert.ok(String(option.label).length > 0 && String(option.label).length <= 100, `${label} option label 100자`);
          assert.ok(String(option.value).length > 0 && String(option.value).length <= 100, `${label} option value 100자`);
          if (option.description != null) assert.ok(String(option.description).length <= 100, `${label} option description 100자`);
        }
      }
    }
  }
}

test("9인 합방 — 명령부터 전체 보기·공유까지 디스코드 상한 안쪽으로 그려진다 (POV_FIXTURE=0 실데이터)", async () => {
  const sessions = newSessions();
  const realEnv = { POV_FIXTURE: "0" };
  const nine = REAL.find((event) => event.eventId === "2026-12-25-lize-tabi-shibuki-rin-nana-riko-toa-rang-mary");
  const tabi = nine.views.find((view) => view.member === "tabi");
  const sourceSec = tabi.anchor + 600;

  // 1) 장면 선택 화면
  const picker = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi" }, sessions, { loadEvents: () => REAL, env: realEnv });
  const pickerData = replyOf(picker);
  assert.match(pickerData.content, /^어느 장면을 볼까요\?/);
  assertDiscordLimits(pickerData, "9인 장면 선택");
  const scene = buttonsOf(pickerData).find((button) => /^pov:scene:/.test(button.custom_id || ""));
  assert.ok(scene);
  const sid = scene.custom_id.split(":")[2];

  // 2) 대상 선택 화면 — 남은 8명이 모두 options 에 들어간다
  const toTarget = await runComponent(scene.custom_id, sessions, { loadEvents: () => REAL, env: realEnv });
  const targetData = updateOf(toTarget);
  assertDiscordLimits(targetData, "9인 대상 선택");
  const targetSelect = selectsOf(targetData).find((select) => select.custom_id === `pov:target:${sid}`);
  assert.equal(targetSelect.options.length, 8, "9인 합방 → 다른 멤버 8명");

  // 3) 대상 한 명 결과
  const single = await runComponent(`pov:target:${sid}`, sessions, { values: ["lize"], loadEvents: () => REAL, env: realEnv });
  assertDiscordLimits(updateOf(single), "9인 단일 결과");
  assert.deepEqual(linkUrls(updateOf(single)).length, 1);

  // 4) 전체 보기 — 8개 링크 버튼이 한 줄 5개씩, 동작 버튼까지 5줄 안에 들어간다
  const all = await runComponent(`pov:all:${sid}`, sessions, { loadEvents: () => REAL, env: realEnv });
  const allData = updateOf(all);
  assertDiscordLimits(allData, "9인 전체 보기");
  assert.equal(linkUrls(allData).length, 8, "8명 모두 링크 버튼");
  assert.equal(allData.components.length, 3, "링크 2줄 + 동작 1줄");
  assert.equal(allData.components[0].components.length, 5);
  assert.equal(allData.components[1].components.length, 3);
  const targets = nine.views.filter((view) => view.member !== "tabi");
  const lines = allData.embeds[0].description.split("\n").filter((line) => line.includes("—"));
  assert.equal(lines.length, targets.length);
  for (const view of targets) {
    const line = lines.find((text) => text.startsWith(`${shortName(view.member)} — `));
    assert.ok(line?.endsWith(`(${STATUS_LABELS[view.status]})`), view.member);
  }
  const hasEstimated = targets.some((view) => view.status === "estimated");
  assert.equal(allData.embeds[0].description.includes(ESTIMATED_NOTE), hasEstimated);

  // 5) 공유 메시지 — 링크 8개를 줄당 5개씩
  const channel = fakeChannel();
  const shared = await runComponent(`pov:share:${sid}`, sessions, { channel, loadEvents: () => REAL, env: realEnv });
  assert.equal(replyOf(shared).content, POV_MESSAGES.SHARED);
  const posted = channel.sent[0];
  assertDiscordLimits(posted, "9인 공유");
  assert.equal(posted.components.length, 2);
  assert.equal(posted.components.flatMap((row) => row.components).length, 8);
  assert.equal(posted.embeds[0].description.includes(ESTIMATED_NOTE), hasEstimated);
});

test("실제 합방 190건 모두 결과·전체 보기 페이로드가 디스코드 상한 안쪽이다", async () => {
  const sessions = newSessions();
  const realEnv = { POV_FIXTURE: "0" };
  for (const event of REAL) {
    const date = kstDateKey(event.start);
    const source = event.views[0];
    const sourceSec = source.anchor + 60;
    if (sourceSec >= source.duration) continue;
    const time = formatTime(sourceSec);
    const base = await runCommand({ 날짜: date, 멤버: source.member, 시간: time }, sessions, {
      loadEvents: () => [event],
      env: realEnv,
    });
    const baseData = replyOf(base);
    assertDiscordLimits(baseData, `${event.eventId} 대상 선택`);
    const sid = sessionIdOf(baseData, "all");
    assert.ok(sid, `${event.eventId} 대상 선택 세션`);

    const all = await runComponent(`pov:all:${sid}`, sessions, { loadEvents: () => [event], env: realEnv });
    const allData = updateOf(all);
    assertDiscordLimits(allData, `${event.eventId} 전체 보기`);
    assert.match(textOf(allData), /전체 보기/);

    for (const target of event.views.slice(1)) {
      const single = await runCommand({ 날짜: date, 멤버: source.member, 시간: time, 대상: target.member }, sessions, {
        loadEvents: () => [event],
        env: realEnv,
      });
      assertDiscordLimits(replyOf(single), `${event.eventId} ${target.member}`);
    }
  }
});

test("날짜 입력은 2026.12.25 · 2026-12-25 · 20261225 · 26.12.25 · 양끝 공백을 모두 받는다", async () => {
  for (const raw of ["2026.12.25", "2026-12-25", "20261225", "26.12.25", " 2026.12.25 ", " 26.12.25 ", "2026/12/25"]) {
    const sessions = newSessions();
    const result = await runCommand({ 날짜: raw, 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }, sessions);
    const data = replyOf(result);
    assert.match(data.content, /^타비 01:23:45 → 리제 01:08:45/, `${JSON.stringify(raw)}`);
    assert.deepEqual(linkUrls(data), ["https://chzzk.naver.com/video/102?currentTime=4125"], raw);
  }

  // 명령 옵션 길이 제한도 8~12자로 넓혀 20261225·공백 포함 입력을 막지 않는다
  const dateOption = POV_COMMAND.options.find((option) => option.name === "날짜");
  assert.equal(dateOption.min_length, 8);
  assert.equal(dateOption.max_length, 12);
});

test("시간 입력 — <a:NN:id> 애니메이션 이모지 토큰도 :NN: 로 되돌리고 범위 밖·형식 오류는 친절하게 안내한다", async () => {
  assert.equal(normalizeTimeInput("01<a:22:1445450752121114725>32"), "01:22:32");
  assert.equal(parseTime("01<a:22:1445450752121114725>32"), 4952);
  assert.equal(parseTime("23<a:59:12345>59"), 86399);
  assert.equal(parseTime("01<:22:123>60"), null, "초 범위");
  assert.equal(parseTime("24<a:00:123>00"), null, "시 범위");

  for (const raw of ["01:23:60", "24:00:00", "99:99:99"]) {
    const sessions = newSessions();
    const result = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: raw }, sessions);
    assert.equal(replyOf(result).content, POV_MESSAGES.BAD_TIME_RANGE, raw);
    assert.equal(sessions.size(), 0);
  }
  for (const raw of ["1:23:45", "01:23", "01:23:45:00", "공부", "01<a:smile:123>32"]) {
    const sessions = newSessions();
    const result = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: raw }, sessions);
    assert.equal(replyOf(result).content, POV_MESSAGES.BAD_TIME_FORMAT, raw);
    assert.equal(sessions.size(), 0);
  }

  const sessions = newSessions();
  const good = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01<a:22:1445450752121114725>32", 대상: "lize" }, sessions);
  assert.match(replyOf(good).content, /타비 01:22:32 → 리제 01:07:32/);
  assert.deepEqual(linkUrls(replyOf(good)), ["https://chzzk.naver.com/video/102?currentTime=4052"]);
});

test("POV_FIXTURE=0 이면 실제 190건만 읽고 예시 합방은 어느 화면에도 새지 않는다", async () => {
  const realOnly = loadPovEvents({ env: {} });
  assert.equal(realOnly.length, 190);
  assert.equal(realOnly.some((event) => isFixtureEvent(event)), false);
  assert.equal(loadPovEvents({ env: { POV_FIXTURE: "0" } }).length, 190);
  assert.equal(loadPovEvents({ env: { POV_FIXTURE: "1" } }).length, FIXTURE_EVENTS.length + 190);

  // 예시 전용 날짜(2026.12.20)는 실데이터에서 빈 날이다
  const sessions = newSessions();
  const noDemo = await runCommand({ 날짜: "2026.12.20", 멤버: "tabi", 시간: "01:00:00" }, sessions, {
    loadEvents: loadPovEvents,
    env: { POV_FIXTURE: "0" },
  });
  assert.equal(replyOf(noDemo).content, POV_MESSAGES.NO_EVENT);
  assert.equal(sessions.size(), 0);

  // 실데이터 2026.12.25 는 9인 합방 하나 → 합방 선택 없이 바로 장면 선택
  const single = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi" }, sessions, {
    loadEvents: loadPovEvents,
    env: { POV_FIXTURE: "0" },
  });
  assert.equal(selectsOf(replyOf(single)).some((select) => /^pov:event:/.test(select.custom_id)), false, "합방 선택 없음");
  assert.match(replyOf(single).content, /^어느 장면을 볼까요\?/);
  assert.equal(sessions.size(), 1);
});

test("같은 날 합방이 여러 개 — 2026.01.12(실데이터)와 2026.12.25(예시+실데이터)에서 합방을 고르게 한다", async () => {
  // 실데이터: 자정을 넘긴 1/11 합방과 1/12 합방 두 개가 모두 유니·히나·리코를 포함
  const sessions = newSessions();
  const realPicker = await runCommand({ 날짜: "2026.01.12", 멤버: "yuni", 시간: "00:10:00" }, sessions, {
    loadEvents: loadPovEvents,
    env: { POV_FIXTURE: "0" },
  });
  const realData = replyOf(realPicker);
  assertDiscordLimits(realData, "2026.01.12 합방 선택");
  const realSelect = selectsOf(realData).find((select) => /^pov:event:/.test(select.custom_id));
  assert.ok(realSelect, "합방 선택 상자");
  assert.deepEqual(realSelect.options.map((option) => option.value), [
    "2026-01-11-yuni-hina-tabi-riko",
    "2026-01-12-yuni-huya-hina-lize-shibuki-rin-riko",
  ]);
  assert.match(realSelect.options[1].label, /유니선배 3주년/);
  const sid = realSelect.custom_id.split(":")[2];

  const chosen = await runComponent(realSelect.custom_id, sessions, {
    values: ["2026-01-12-yuni-huya-hina-lize-shibuki-rin-riko"],
    loadEvents: loadPovEvents,
    env: { POV_FIXTURE: "0" },
  });
  const targetSelect = selectsOf(updateOf(chosen)).find((select) => select.custom_id === `pov:target:${sid}`);
  assert.equal(targetSelect.options.length, 6, "7인 합방 → 다른 멤버 6명");

  // 예시 모드: 같은 2026.12.25 에 예시 합방(demo-1225)과 실제 9인 합방이 함께 있어 고르게 한다
  const fixtureSessions = newSessions();
  const fixturePicker = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:00:00" }, fixtureSessions, {
    loadEvents: loadPovEvents,
    env: { POV_FIXTURE: "1" },
  });
  const fixtureData = replyOf(fixturePicker);
  assertDiscordLimits(fixtureData, "2026.12.25 합방 선택");
  const fixtureSelect = selectsOf(fixtureData).find((select) => /^pov:event:/.test(select.custom_id));
  assert.deepEqual(fixtureSelect.options.map((option) => option.value), [
    "2026-12-25-lize-tabi-shibuki-rin-nana-riko-toa-rang-mary",
    "demo-1225",
  ], "시작 시각 순 — 실제 합방이 먼저, 예시가 뒤");
  const fixtureSid = fixtureSelect.custom_id.split(":")[2];
  const realChosen = await runComponent(fixtureSelect.custom_id, fixtureSessions, {
    values: ["2026-12-25-lize-tabi-shibuki-rin-nana-riko-toa-rang-mary"],
    loadEvents: loadPovEvents,
    env: { POV_FIXTURE: "1" },
  });
  const realTargets = selectsOf(updateOf(realChosen)).find((select) => select.custom_id === `pov:target:${fixtureSid}`);
  assert.equal(realTargets.options.length, 8, "실제 9인 합방 → 다른 멤버 8명");

  // 예시 합방을 고르면 예시 데이터(demo-1225)의 대상 목록으로 이어진다
  const demoPickSessions = newSessions();
  const demoStart = await runCommand({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:00:00" }, demoPickSessions, {
    loadEvents: loadPovEvents,
    env: { POV_FIXTURE: "1" },
  });
  const demoPick = selectsOf(replyOf(demoStart)).find((select) => /^pov:event:/.test(select.custom_id));
  const demoSid = demoPick.custom_id.split(":")[2];
  const demoChosen = await runComponent(demoPick.custom_id, demoPickSessions, {
    values: ["demo-1225"],
    loadEvents: loadPovEvents,
    env: { POV_FIXTURE: "1" },
  });
  const demoTargetSelect = selectsOf(updateOf(demoChosen)).find((select) => select.custom_id === `pov:target:${demoSid}`);
  assert.deepEqual(demoTargetSelect.options.map((option) => option.value), ["lize"]);
});
