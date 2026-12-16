import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/store.js";
import {
  commandDefinitions,
  handleCommand,
  buildSettingsEmbed,
  describeSettings,
  describeRecent,
  sortByFire,
  bestPeak,
  normalizeSort,
  RECEIVE_CHOICES,
  SORT_CHOICES,
} from "../src/commands.js";
import { broadcastTargets, runBroadcast } from "../src/broadcast.js";

const GUILD = "1546731361757569125";
const OWNER = "940763046463291472";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-cmd-"));
}

function makeInteraction({
  sub,
  commandName = "하이라이트",
  options = {},
  perms = true,
  guildId = GUILD,
  guild = { name: "타비 & 스텔", ownerId: OWNER },
  channelId = "111",
  channel = null,
  user = { username: "yong", globalName: "지용" },
} = {}) {
  const interaction = {
    commandName,
    guildId,
    guild,
    channelId,
    channel,
    user,
    memberPermissions: { has: () => perms },
    options: {
      getSubcommand: () => sub,
      getString: (name) => (name in options ? options[name] : null),
      getInteger: (name) => (name in options ? options[name] : null),
      getBoolean: (name) => (name in options ? options[name] : null),
      getChannel: (name) => (name in options ? options[name] : null),
      getRole: (name) => (name in options ? options[name] : null),
    },
    reply: async (payload) => {
      interaction.replied = payload;
      return payload;
    },
  };
  return interaction;
}

test("명령어 정의 — 새 옵션과 /봇 공지받기", () => {
  const commands = commandDefinitions();
  const highlight = commands.find((c) => c.name === "하이라이트");
  const setting = highlight.options.find((o) => o.name === "설정");
  assert.deepEqual(
    setting.options.map((o) => o.name),
    ["채널", "멤버", "알림", "민감도", "멘션", "역할"]
  );
  assert.deepEqual(
    setting.options.find((o) => o.name === "민감도").choices.map((c) => c.value),
    ["normal", "sensitive", "quiet"]
  );
  assert.deepEqual(
    setting.options.find((o) => o.name === "멘션").choices.map((c) => c.value),
    ["none", "everyone", "here", "owner", "role"]
  );
  assert.equal(setting.options.find((o) => o.name === "역할").type, 8);
  assert.equal(setting.options.find((o) => o.name === "역할").required, false);

  const view = highlight.options.find((o) => o.name === "보기");
  assert.deepEqual(
    view.options.find((o) => o.name === "정렬").choices.map((c) => c.value),
    ["latest", "fire"]
  );
  assert.deepEqual(SORT_CHOICES.map((c) => c.name), ["최신순", "화력순"]);

  const quiet = highlight.options.find((o) => o.name === "방해금지");
  const start = quiet.options.find((o) => o.name === "시작");
  const end = quiet.options.find((o) => o.name === "종료");
  assert.equal(start.type, 4);
  assert.equal(start.min_value, 0);
  assert.equal(start.max_value, 23);
  assert.equal(end.type, 4);
  assert.equal(quiet.options.find((o) => o.name === "끄기").type, 5);

  assert.ok(highlight.options.some((o) => o.name === "내설정"));

  const bot = commands.find((c) => c.name === "봇");
  assert.ok(bot);
  const receive = bot.options.find((o) => o.name === "공지받기");
  const receiveOption = receive.options.find((o) => o.name === "알림");
  assert.equal(receiveOption.required, true);
  assert.deepEqual(RECEIVE_CHOICES.map((c) => c.value), ["on", "off"]);
  const channel = receive.options.find((o) => o.name === "채널");
  assert.equal(channel.type, 7);
  assert.deepEqual(channel.channel_types, [0, 5]);
  assert.deepEqual(
    receive.options.find((o) => o.name === "멘션").choices.map((c) => c.value),
    ["none", "everyone", "here", "owner", "role"]
  );
  assert.equal(receive.options.find((o) => o.name === "역할").type, 8);
});

test("/하이라이트 설정 — 민감도·멘션·역할을 저장하고 문구에 보여 준다", async () => {
  const store = createStore({ dir: tmpDir() });
  const interaction = makeInteraction({
    sub: "설정",
    options: {
      채널: { id: "222" },
      멤버: "전체",
      알림: "realtime_and_instant",
      민감도: "sensitive",
      멘션: "role",
      역할: { id: "555" },
    },
  });
  await handleCommand({ interaction, store, collector: {}, log: () => {} });
  const guild = store.guild(GUILD);
  assert.equal(guild.sensitivity, "sensitive");
  assert.equal(guild.mention, "role");
  assert.equal(guild.mentionRoleId, "555");
  assert.match(interaction.replied.content, /민감도 · 민감/);
  assert.match(interaction.replied.content, /멘션 · <@&555>/);
  assert.equal(interaction.replied.ephemeral, true);

  // 역할 멘션인데 역할을 안 골랐으면(이전 역할도 없으면) 저장하지 않고 안내한다.
  const fresh = createStore({ dir: tmpDir() });
  const bad = makeInteraction({
    sub: "설정",
    options: { 채널: { id: "222" }, 멤버: "전체", 알림: "realtime", 민감도: "quiet", 멘션: "role" },
  });
  await handleCommand({ interaction: bad, store: fresh, collector: {}, log: () => {} });
  assert.match(bad.replied.content, /역할/);
  assert.equal(fresh.guild(GUILD), null, "실패한 설정은 저장되지 않는다");

  // 역할만 넘기면 멘션을 '원하는 역할'로 본다.
  const roleOnly = makeInteraction({
    sub: "설정",
    options: { 채널: { id: "222" }, 멤버: "전체", 알림: "realtime", 역할: { id: "777" } },
  });
  await handleCommand({ interaction: roleOnly, store, collector: {}, log: () => {} });
  assert.equal(store.guild(GUILD).mention, "role");
  assert.equal(store.guild(GUILD).mentionRoleId, "777");
  assert.equal(store.guild(GUILD).sensitivity, "sensitive", "안 넘긴 민감도는 이전 값을 지킨다");

  // @everyone 과 서버장
  const everyone = makeInteraction({
    sub: "설정",
    options: { 채널: { id: "222" }, 멤버: "전체", 멘션: "everyone" },
  });
  await handleCommand({ interaction: everyone, store, collector: {}, log: () => {} });
  assert.equal(store.guild(GUILD).mention, "everyone");
  assert.equal(store.guild(GUILD).mentionRoleId, "");

  const owner = makeInteraction({
    sub: "설정",
    options: { 채널: { id: "222" }, 멤버: "전체", 멘션: "owner" },
  });
  await handleCommand({ interaction: owner, store, collector: {}, log: () => {} });
  assert.equal(store.guild(GUILD).mention, "owner");
  assert.equal(store.guild(GUILD).mentionOwnerId, OWNER);

  // 예전처럼 새 옵션 없이 부르면 민감도 보통·멘션 없음
  const legacy = createStore({ dir: tmpDir() });
  const old = makeInteraction({ sub: "설정", options: { 채널: { id: "222" }, 멤버: "전체", 알림: "both" } });
  await handleCommand({ interaction: old, store: legacy, collector: {}, log: () => {} });
  assert.equal(legacy.guild(GUILD).sensitivity, "normal");
  assert.equal(legacy.guild(GUILD).mention, "none");
});

test("/하이라이트 내설정 — 설정이 없으면 안내, 있으면 ephemeral 임베드", async () => {
  const store = createStore({ dir: tmpDir() });
  const none = makeInteraction({ sub: "내설정" });
  await handleCommand({ interaction: none, store, collector: {}, log: () => {} });
  assert.match(none.replied.content, /하이라이트 설정/);
  assert.equal(none.replied.ephemeral, true);

  const store2 = createStore({ dir: tmpDir() });
  await handleCommand({
    interaction: makeInteraction({
      sub: "설정",
      options: { 채널: { id: "222" }, 멤버: "아라하시 타비", 알림: "realtime_and_instant", 민감도: "quiet", 멘션: "everyone" },
    }),
    store: store2,
    collector: {},
    log: () => {},
  });
  await handleCommand({
    interaction: makeInteraction({
      sub: "방해금지",
      options: { 시작: 1, 종료: 7 },
    }),
    store: store2,
    collector: {},
    log: () => {},
  });
  await handleCommand({
    interaction: makeInteraction({
      commandName: "봇",
      sub: "공지받기",
      options: { 알림: "on", 채널: { id: "333", name: "봇-공지" }, 멘션: "here" },
    }),
    store: store2,
    collector: {},
    log: () => {},
  });

  const mine = makeInteraction({ sub: "내설정" });
  await handleCommand({ interaction: mine, store: store2, collector: {}, log: () => {} });
  assert.equal(mine.replied.ephemeral, true);
  const embed = mine.replied.embeds[0];
  const field = (name) => embed.fields.find((f) => f.name.includes(name)).value;
  assert.match(field("알림 채널"), /<#222>/);
  assert.match(field("구독 멤버"), /아라하시 타비/);
  assert.match(field("민감도"), /조용/);
  assert.match(field("멘션"), /@everyone/);
  assert.match(field("방해금지"), /01:00 ~ 07:00/);
  assert.match(field("봇 공지"), /<#333>/);
  assert.match(field("봇 공지"), /@here/);

  // 엠베드 빌더 직접 확인 — 공지 받지 않기
  const off = buildSettingsEmbed({ guild: store2.guild(GUILD), announcement: { enabled: false } });
  assert.equal(off.fields.find((f) => f.name.includes("봇 공지")).value, "받지 않기");
  assert.match(describeSettings(store2.guild(GUILD)), /방해금지 · 01:00 ~ 07:00/);
});

test("/하이라이트 방해금지 — 설정·끄기·권한·잘못된 값", async () => {
  const store = createStore({ dir: tmpDir() });
  const noGuild = makeInteraction({ sub: "방해금지", options: { 시작: 1, 종료: 7 } });
  await handleCommand({ interaction: noGuild, store, collector: {}, log: () => {} });
  assert.match(noGuild.replied.content, /하이라이트 설정/);

  const setup = makeInteraction({ sub: "설정", options: { 채널: { id: "222" }, 멤버: "전체" } });
  await handleCommand({ interaction: setup, store, collector: {}, log: () => {} });

  const denied = makeInteraction({ sub: "방해금지", options: { 시작: 1, 종료: 7 }, perms: false });
  await handleCommand({ interaction: denied, store, collector: {}, log: () => {} });
  assert.match(denied.replied.content, /관리 권한/);
  assert.equal(store.guild(GUILD).quietStart, -1);

  const set = makeInteraction({ sub: "방해금지", options: { 시작: 1, 종료: 7 } });
  await handleCommand({ interaction: set, store, collector: {}, log: () => {} });
  assert.equal(store.guild(GUILD).quietStart, 1);
  assert.equal(store.guild(GUILD).quietEnd, 7);
  assert.match(set.replied.content, /01:00 ~ 07:00/);

  const same = makeInteraction({ sub: "방해금지", options: { 시작: 3, 종료: 3 } });
  await handleCommand({ interaction: same, store, collector: {}, log: () => {} });
  assert.match(same.replied.content, /같으면/);
  assert.equal(store.guild(GUILD).quietStart, 1, "잘못된 값은 저장하지 않는다");

  const missing = makeInteraction({ sub: "방해금지", options: { 시작: 1 } });
  await handleCommand({ interaction: missing, store, collector: {}, log: () => {} });
  assert.match(missing.replied.content, /시작.*종료/);

  const off = makeInteraction({ sub: "방해금지", options: { 끄기: true } });
  await handleCommand({ interaction: off, store, collector: {}, log: () => {} });
  assert.equal(store.guild(GUILD).quietStart, -1);
  assert.equal(store.guild(GUILD).quietEnd, -1);

  // 방해금지를 바꿔도 다른 설정은 그대로 남는다.
  assert.equal(store.guild(GUILD).channelId, "222");
  assert.equal(store.guild(GUILD).mode, "realtime_and_instant");
});

test("/하이라이트 보기 정렬 — 최신순(기본)과 화력순(최고 배수·분당 기준)", async () => {
  const sessions = [
    { memberId: "tabi", memberName: "아라하시 타비", title: "최신 방송", videoNo: 100, openAt: 300, peaks: [{ offsetSec: 60, reason: "채팅 2.4배", ratio: 2.4, perMin: 200 }] },
    { memberId: "tabi", memberName: "아라하시 타비", title: "화력 방송", videoNo: 200, openAt: 200, peaks: [{ offsetSec: 120, reason: "채팅 2.0배", ratio: 2.0, perMin: 100 }, { offsetSec: 300, reason: "채팅 5.0배", ratio: 5.0, perMin: 120 }] },
    { memberId: "tabi", memberName: "아라하시 타비", title: "진행 중", videoNo: 0, openAt: 400, peaks: [] },
  ];
  const store = { recent: () => sessions };

  const latest = makeInteraction({ sub: "보기", options: { 개수: 5 } });
  await handleCommand({ interaction: latest, store, collector: {}, log: () => {} });
  assert.equal(latest.replied.content.split("\n")[0].includes("100"), true, "기본은 최신순");

  const fire = makeInteraction({ sub: "보기", options: { 개수: 5, 정렬: "fire" } });
  await handleCommand({ interaction: fire, store, collector: {}, log: () => {} });
  const lines = fire.replied.content.split("\n");
  assert.equal(lines[0].includes("200"), true, "화력순은 최고 배수가 가장 센 방송이 먼저");
  assert.equal(lines[1].includes("100"), true);
  // 화력순에서는 그 방송의 가장 센 피크(5.0배)를 보여 준다.
  assert.match(lines[0], /00:05:00/);

  assert.equal(normalizeSort("이상한값"), "latest");
  assert.equal(bestPeak(sessions[1]).ratio, 5);
  assert.deepEqual(sortByFire(sessions.filter((s) => s.videoNo)).map((s) => s.videoNo), [200, 100]);
  assert.match(describeRecent(sessions, { sort: "fire" }), /^.*200/);
  assert.match(describeRecent(sessions, { sort: "latest" }), /^.*100/);
});

test("/봇 공지받기 — 받기/받지 않기·채널·멘션·역할과 변동 기록", async () => {
  const store = createStore({ dir: tmpDir() });

  const denied = makeInteraction({
    commandName: "봇",
    sub: "공지받기",
    options: { 알림: "on", 채널: { id: "333" } },
    perms: false,
  });
  await handleCommand({ interaction: denied, store, collector: {}, log: () => {} });
  assert.match(denied.replied.content, /관리 권한/);
  assert.equal(store.announcement(GUILD), null);

  const on = makeInteraction({
    commandName: "봇",
    sub: "공지받기",
    options: { 알림: "on", 채널: { id: "333", name: "봇-공지" }, 멘션: "role", 역할: { id: "555" } },
  });
  await handleCommand({ interaction: on, store, collector: {}, log: () => {} });
  const saved = store.announcement(GUILD);
  assert.equal(saved.enabled, true);
  assert.equal(saved.channelId, "333");
  assert.equal(saved.mention, "role");
  assert.equal(saved.mentionRoleId, "555");
  assert.match(on.replied.content, /<#333>/);

  const events = store.events();
  assert.equal(events[0].type, "notice_on");
  assert.match(events[0].detail, /^봇 공지 받기 · #봇-공지/);
  assert.equal(events[0].guildId, GUILD);

  // 채널을 비우면 지금 이 채널로
  const here = makeInteraction({
    commandName: "봇",
    sub: "공지받기",
    options: { 알림: "on", 멘션: "everyone" },
    channelId: "444",
    channel: { id: "444", name: "일반" },
  });
  await handleCommand({ interaction: here, store, collector: {}, log: () => {} });
  assert.equal(store.announcement(GUILD).channelId, "444");
  assert.equal(store.announcement(GUILD).mention, "everyone");
  assert.equal(store.announcement(GUILD).mentionOwnerId, "");

  // 멘션을 비우면 기존 멘션 유지
  const keep = makeInteraction({ commandName: "봇", sub: "공지받기", options: { 알림: "on", 채널: { id: "333" } } });
  await handleCommand({ interaction: keep, store, collector: {}, log: () => {} });
  assert.equal(store.announcement(GUILD).mention, "everyone");

  // 역할 멘션인데 역할이 없으면 저장하지 않는다.
  const badRole = makeInteraction({
    commandName: "봇",
    sub: "공지받기",
    options: { 알림: "on", 채널: { id: "333" }, 멘션: "role" },
  });
  await handleCommand({ interaction: badRole, store, collector: {}, log: () => {} });
  assert.match(badRole.replied.content, /역할/);
  assert.equal(store.announcement(GUILD).mention, "everyone");

  // 받지 않기
  const off = makeInteraction({ commandName: "봇", sub: "공지받기", options: { 알림: "off" } });
  await handleCommand({ interaction: off, store, collector: {}, log: () => {} });
  assert.equal(store.announcement(GUILD).enabled, false);
  assert.equal(store.events()[0].type, "notice_off");
  assert.match(store.events()[0].detail, /봇 공지 받기 끄기/);

  // 재시작해도 남는다
  store.flush({ force: true });
  const again = createStore({ dir: store.dir });
  assert.equal(again.announcement(GUILD).enabled, false);
  assert.equal(again.announcement(GUILD).channelId, "333");
});

test("POST /broadcast — /봇 공지받기 설정이 최우선: 받지 않기는 빼고 채널·멘션을 따른다", async () => {
  const store = createStore({ dir: tmpDir() });
  store.setGuild("1", { channelId: "111", members: "all" });
  store.setGuild("2", { channelId: "222", members: "all" });
  store.setAnnouncement("2", { enabled: false });
  store.setGuild("3", { channelId: "333", members: "all" });
  store.setAnnouncement("3", { enabled: true, channelId: "444", mention: "everyone" });
  store.setAnnouncement("4", { enabled: true, channelId: "555", mention: "role", mentionRoleId: "777" });
  store.setAnnouncement("5", { enabled: true, channelId: "666", mention: "owner", mentionOwnerId: "888" });

  const { targets, guilds } = broadcastTargets(store);
  assert.equal(guilds, 4, "받지 않기 서버(2)는 빠진다");
  assert.deepEqual(targets.map((t) => t.channelId).sort(), ["111", "444", "555", "666"].sort());

  const sent = [];
  const cache = new Map();
  const client = {
    isReady: () => true,
    channels: {
      cache,
      fetch: async (id) => {
        if (!cache.has(id)) {
          const channel = { id, send: async (payload) => sent.push({ id, payload }) };
          cache.set(id, channel);
        }
        return cache.get(id);
      },
    },
  };
  const out = await runBroadcast({ client, store, title: "안내", content: "본문", now: Date.parse("2026-12-17T07:00:00+09:00") });
  assert.equal(out.status, 200);
  assert.equal(out.body.total, 4);
  assert.equal(out.body.sent, 4);
  const byId = Object.fromEntries(sent.map((s) => [s.id, s.payload]));
  assert.equal("content" in byId["111"], false, "설정 없는 서버는 멘션 없음");
  assert.deepEqual(byId["111"].allowed_mentions, { parse: [] });
  assert.equal(byId["444"].content, "@everyone");
  assert.deepEqual(byId["444"].allowed_mentions, { parse: ["everyone"] });
  assert.equal(byId["555"].content, "<@&777>");
  assert.deepEqual(byId["555"].allowed_mentions, { parse: ["roles"], roles: ["777"] });
  assert.equal(byId["666"].content, "<@888>");
  assert.deepEqual(byId["666"].allowed_mentions, { parse: ["users"], users: ["888"] });
  assert.equal(byId["444"].embeds[0].title, "안내");
  assert.equal(sent.some((s) => s.id === "222" || s.id === "333"), false, "받지 않기·바꾼 채널은 원래 채널로 안 간다");
});
