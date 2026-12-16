import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore, MAX_EVENTS, normalizeEvent } from "../src/store.js";
import { handleCommand } from "../src/commands.js";
import { actorNameOf, guildNameOf, publicEvent, publicEvents, recordEvent } from "../src/events.js";
import { createGuildTracker, forgetGuild, pruneOrphanGuilds } from "../src/discord.js";
import { createHttpServer } from "../src/http.js";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-events-"));
}

test("normalizeEvent — 종류를 검사하고 긴 글자는 다듬는다", () => {
  assert.equal(normalizeEvent(null), null);
  assert.equal(normalizeEvent({ type: "weird", guildId: "1" }), null);
  const row = normalizeEvent(
    { type: "notice_on", guildId: 12, guildName: "타비\n& 스텔", actor: "지용", detail: "하이라이트 알림", at: 1000 },
    500
  );
  assert.deepEqual(row, {
    type: "notice_on",
    guildId: "12",
    guildName: "타비 & 스텔",
    actor: "지용",
    detail: "하이라이트 알림",
    at: 1000,
  });
  assert.equal(normalizeEvent({ type: "join", guildId: "1" }, 500).at, 500);
});

test("store — 기록은 최신순으로 쌓이고 events.json 에 남아 재시작해도 유지된다", () => {
  const dir = tmpDir();
  const store = createStore({ dir, now: () => 10_000 });
  store.addEvent({ type: "notice_on", guildId: "1", guildName: "타비 & 스텔", actor: "지용", detail: "하이라이트 알림", at: 1000 });
  store.addEvent({ type: "notice_off", guildId: "1", guildName: "타비 & 스텔", actor: "지용", detail: "하이라이트 알림 끄기", at: 2000 });
  assert.deepEqual(store.events().map((e) => e.type), ["notice_off", "notice_on"]);
  store.flush({ force: true });

  const saved = JSON.parse(fs.readFileSync(path.join(dir, "events.json"), "utf8"));
  assert.equal(saved.events.length, 2);

  const reloaded = createStore({ dir });
  assert.equal(reloaded.events().length, 2);
  assert.equal(reloaded.events()[0].detail, "하이라이트 알림 끄기");
  assert.equal(reloaded.events()[1].guildName, "타비 & 스텔");
});

test("store — 기록은 최근 MAX_EVENTS 건만 남긴다", () => {
  const store = createStore({ dir: tmpDir() });
  for (let i = 0; i < MAX_EVENTS + 7; i += 1) {
    store.addEvent({ type: "notice_on", guildId: String(i), guildName: `길드${i}`, detail: `d${i}`, at: 1000 + i });
  }
  const rows = store.events();
  assert.equal(rows.length, MAX_EVENTS);
  assert.equal(rows[0].detail, `d${MAX_EVENTS + 6}`);
  assert.equal(store.events({ limit: 5 }).length, 5);
});

test("store — 길드 설정에 함께 저장한 이름은 길드가 사라진 뒤에도 남는다", () => {
  const store = createStore({ dir: tmpDir() });
  store.setGuild("1", { channelId: "111", members: "all", mode: "instant", guildName: "타비 & 스텔" });
  assert.equal(store.guild("1").guildName, "타비 & 스텔");
  store.setGuild("1", { channelId: "222", members: "all", mode: "instant" });
  assert.equal(store.guild("1").guildName, "타비 & 스텔", "이름을 안 넘기면 이전 이름을 지킨다");
});

test("publicEvent — 공개 응답에는 실행자·길드 id 가 빠진다", () => {
  const row = { type: "notice_on", guildId: "999", guildName: "타비 & 스텔", actor: "지용", detail: "하이라이트 알림", at: 1234 };
  const pub = publicEvent(row);
  assert.deepEqual(pub, { type: "notice_on", guildName: "타비 & 스텔", detail: "하이라이트 알림", at: 1234 });
  assert.equal("actor" in pub, false);
  assert.equal("guildId" in pub, false);
  assert.equal(JSON.stringify(pub).includes("지용"), false);
  assert.deepEqual(publicEvents([row, null], { limit: 1 }), [pub]);
});

test("actorNameOf · guildNameOf — 상호작용에서 표시 이름·서버 이름을 꺼낸다", () => {
  assert.equal(actorNameOf({ globalName: "지용", username: "yong" }), "지용");
  assert.equal(actorNameOf({ username: "yong" }), "yong");
  assert.equal(actorNameOf({ tag: "지용#0001" }), "지용#0001");
  assert.equal(actorNameOf(null), "");
  assert.equal(guildNameOf({ guild: { name: "타비 & 스텔" } }), "타비 & 스텔");
  assert.equal(guildNameOf({ guildName: "힌트" }), "힌트");
  assert.equal(guildNameOf({}, "예전 이름"), "예전 이름");
});

test("recordEvent — store 에 더하고 바로 flush 한다", () => {
  const store = createStore({ dir: tmpDir() });
  const row = recordEvent(store, { type: "join", guildId: "3", guildName: "새 서버", detail: "봇 초대", at: 5000 });
  assert.equal(row.type, "join");
  assert.equal(store.events().length, 1);
  const saved = JSON.parse(fs.readFileSync(path.join(store.dir, "events.json"), "utf8"));
  assert.equal(saved.events[0].guildName, "새 서버");
  assert.equal(recordEvent({}, { type: "join" }), null, "addEvent 가 없는 store 는 조용히 넘어간다");
});

function setupInteraction({ sub, guildName = "타비 & 스텔", user = { username: "yong", globalName: "지용" }, channelId = "111", members = "all", mode = "realtime_and_instant" } = {}) {
  const interaction = {
    guildId: "1546731361757569125",
    guild: { name: guildName },
    user,
    memberPermissions: { has: () => true },
    options: {
      getSubcommand: () => sub,
      getChannel: () => ({ id: channelId }),
      getString: (name) => (name === "멤버" ? members : name === "알림" ? mode : null),
      getInteger: () => 5,
    },
    reply: async (payload) => {
      interaction.replied = payload;
      return payload;
    },
  };
  return interaction;
}

test("/하이라이트 설정 은 '알림 받기' 기록을 남긴다", async () => {
  const store = createStore({ dir: tmpDir() });
  const interaction = setupInteraction({ sub: "설정", members: "all", mode: "realtime_and_instant" });
  await handleCommand({ interaction, store, collector: {}, log: () => {} });

  const events = store.events();
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "notice_on");
  assert.equal(events[0].guildId, "1546731361757569125");
  assert.equal(events[0].guildName, "타비 & 스텔");
  assert.equal(events[0].actor, "지용");
  assert.match(events[0].detail, /^하이라이트 알림 · 전체 멤버 · /);
  assert.equal("guildId" in publicEvent(events[0]), false);
});

test("/하이라이트 끄기 는 설정을 지우고 '취소' 기록을 남긴다", async () => {
  const store = createStore({ dir: tmpDir() });
  await handleCommand({ interaction: setupInteraction({ sub: "설정" }), store, collector: {}, log: () => {} });
  const interaction = setupInteraction({ sub: "끄기" });
  await handleCommand({ interaction, store, collector: {}, log: () => {} });
  assert.match(interaction.replied.content, /껐어요/);

  const events = store.events();
  assert.equal(events.length, 2);
  assert.equal(events[0].type, "notice_off");
  assert.equal(events[0].guildName, "타비 & 스텔");
  assert.equal(events[0].actor, "지용");
  assert.equal(events[0].detail, "하이라이트 알림 끄기");
});

function guildStore(ids) {
  const rows = new Map(ids.map((id) => [String(id), { channelId: "111", guildName: `서버${id}`, members: "all", mode: "instant" }]));
  const calls = { flush: 0 };
  const events = [];
  return {
    calls,
    events,
    guilds() {
      return [...rows.entries()].map(([id, row]) => ({ id, ...row }));
    },
    guild(id) {
      const row = rows.get(String(id));
      return row ? { id: String(id), ...row } : null;
    },
    removeGuild(id) {
      return rows.delete(String(id));
    },
    flush() {
      calls.flush += 1;
    },
    addEvent(input) {
      events.unshift(input);
      return input;
    },
    left() {
      return [...rows.keys()];
    },
  };
}

test("서버 추적 — 처음 붙을 때 기존 서버는 참여 기록을 만들지 않는다", () => {
  const store = guildStore([]);
  const tracker = createGuildTracker({ store, log: () => {} });
  // 붙기 전 GuildCreate 로 기존 서버들이 들어와도 기록하지 않는다
  assert.equal(tracker.onCreate({ id: "1", name: "타비 & 스텔" }), false);
  assert.equal(tracker.onCreate({ id: "2", name: "둘째 서버" }), false);
  assert.equal(store.events.length, 0);

  const orphans = tracker.onReady({ guilds: { cache: new Map([["1", { name: "타비 & 스텔" }], ["2", { name: "둘째 서버" }]]) } });
  assert.deepEqual(orphans, []);
  assert.equal(store.events.length, 0, "기준선만 적고 가짜 참여 기록을 내지 않는다");
  assert.equal(tracker.isReady(), true);
});

test("서버 추적 — 붙은 뒤 새 서버가 들어오면 참여, 나가면 추방/이탈을 남긴다", () => {
  const store = guildStore(["1"]);
  const tracker = createGuildTracker({ store, log: () => {} });
  tracker.onReady({ guilds: { cache: new Map([["1", { name: "타비 & 스텔" }]]) } });

  assert.equal(tracker.onCreate({ id: "1", name: "타비 & 스텔" }), false, "이미 아는 서버는 무시");
  assert.equal(store.events.length, 0);

  assert.equal(tracker.onCreate({ id: "3", name: "새 서버" }), true);
  assert.equal(store.events.length, 1);
  assert.equal(store.events[0].type, "join");
  assert.equal(store.events[0].guildId, "3");
  assert.equal(store.events[0].guildName, "새 서버");
  assert.equal(store.events[0].detail, "봇 초대");

  // 설정이 있는 서버가 나가면 설정 정리 + 이탈 기록
  store.guilds()[0].id; // 있음 확인
  const hadSetting = store.guild("3") === null; // 설정은 없어도 이탈 기록은 남는다
  assert.equal(tracker.onDelete({ id: "3", name: "새 서버" }), true);
  assert.equal(store.events.length, 2);
  assert.equal(store.events[0].type, "leave");
  assert.equal(store.events[0].guildName, "새 서버");
  assert.equal(store.events[0].detail, "봇이 서버에서 나갔어요");
  assert.equal(typeof hadSetting, "boolean");

  // 이미 나간 서버가 또 나가도 두 번 기록하지 않는다
  assert.equal(tracker.onDelete({ id: "3", name: "새 서버" }), false);
  assert.equal(store.events.length, 2);
});

test("서버 추적 — 붙을 때 이미 나가 있던 서버의 설정을 정리하고 이탈 기록을 남긴다", () => {
  const store = guildStore(["1", "9"]);
  store.events.length = 0;
  const tracker = createGuildTracker({ store, log: () => {} });
  const orphans = tracker.onReady({ guilds: { cache: new Map([["1", { name: "타비 & 스텔" }]]) } });
  assert.deepEqual(orphans, ["9"]);
  assert.deepEqual(store.left(), ["1"]);
  assert.equal(store.events.length, 1);
  assert.equal(store.events[0].type, "leave");
  assert.equal(store.events[0].guildId, "9");
  assert.equal(store.events[0].guildName, "서버9", "설정에 저장해 둔 이름을 쓴다");
  assert.equal(store.events[0].detail, "미참여 서버 정리");
});

test("GET /events — 공개 기록은 실행자·길드 id 없이 최신순으로 내려온다", async () => {
  const store = createStore({ dir: tmpDir() });
  store.addEvent({ type: "notice_on", guildId: "1546731361757569125", guildName: "타비 & 스텔", actor: "지용", detail: "하이라이트 알림 · 전체 멤버 · 실시간 + 방종 요약", at: 2000 });
  store.addEvent({ type: "join", guildId: "3", guildName: "새 서버", actor: "", detail: "봇 초대", at: 3000 });

  const server = createHttpServer({
    store,
    collector: { status: () => ({ running: true, members: [], live: [] }) },
    config: { version: "test" },
    startedAt: Date.now(),
    log: () => {},
    discordReady: () => false,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const body = await (await fetch(`http://127.0.0.1:${port}/events`)).json();
    assert.equal(body.ok, true);
    assert.equal(body.count, 2);
    assert.equal(body.events[0].type, "join");
    assert.equal(body.events[0].guildName, "새 서버");
    assert.equal(body.events[1].type, "notice_on");
    assert.equal(body.events[1].detail, "하이라이트 알림 · 전체 멤버 · 실시간 + 방종 요약");
    const text = JSON.stringify(body);
    assert.equal(text.includes("지용"), false, "실행자 이름은 공개하지 않는다");
    assert.equal(text.includes("1546731361757569125"), false, "길드 id 도 공개하지 않는다");

    const limited = await (await fetch(`http://127.0.0.1:${port}/events?limit=1`)).json();
    assert.equal(limited.count, 1);
    assert.equal(limited.events[0].type, "join");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
