import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/store.js";
import { checkRealtime, REALTIME_DEFAULTS } from "../src/realtime.js";
import {
  normalizeSensitivity,
  sensitivityConfig,
  sensitivityLabel,
  SENSITIVITY_PRESETS,
  SENSITIVITY_CHOICES,
} from "../src/sensitivity.js";
import { mentionFor, applyMention, describeMention, MENTION_CHOICES, normalizeMentionType } from "../src/mentions.js";
import { normalizeQuietHours, quietHoursOf, isQuietAt, describeQuiet } from "../src/quiet.js";
import { notifyRealtime, notifySession, buildSessionPayload } from "../src/notify.js";

const tabi = { id: "tabi", name: "아라하시 타비", color: "#a9e5ff", channelId: "a6c4ddb09cdb160478996007bff35296" };

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-settings-"));
}

function summary(over = {}) {
  return { chatPerMin: 84, baselinePerMin: 20, ratio: 4.2, laughShare: 0.5, questionShare: 0, donations: 0, sampleSec: 60, windows: 6, ...over };
}

const session = {
  id: "tabi:L1",
  memberId: "tabi",
  memberName: "아라하시 타비",
  title: "테스트 방송",
  openAt: Date.parse("2026-12-14T21:00:00+09:00"),
  videoNo: 16540256,
  peaks: [{ offsetSec: 2530, reason: "채팅 3.4배", count: 34, ratio: 3.4, perMin: 204 }],
};

/** 채널.send 를 모으는 가짜 디스코드 클라이언트. */
function fakeClient(channelIds) {
  const sent = [];
  const cache = new Map();
  for (const id of channelIds) {
    cache.set(id, { id, send: async (payload) => sent.push({ id, payload }) });
  }
  return { client: { channels: { cache } }, sent };
}

test("민감도 — 보통은 기존 기준 그대로, 민감·조용은 프리셋을 덮어쓴다", () => {
  assert.equal(REALTIME_DEFAULTS.ratio, 2.2);
  assert.equal(REALTIME_DEFAULTS.minPerMin, 30);
  assert.deepEqual(
    SENSITIVITY_CHOICES.map((c) => c.value),
    ["normal", "sensitive", "quiet"]
  );
  assert.equal(normalizeSensitivity("이상한값"), "normal");
  assert.equal(normalizeSensitivity("sensitive"), "sensitive");

  const normal = sensitivityConfig({ ratio: 2.2, minPerMin: 30 }, "normal");
  assert.equal(normal.ratio, 2.2);
  assert.equal(normal.minPerMin, 30);
  assert.equal(SENSITIVITY_PRESETS.sensitive.ratio, 1.6);
  assert.equal(SENSITIVITY_PRESETS.sensitive.minPerMin, 20);
  assert.equal(SENSITIVITY_PRESETS.quiet.ratio, 3.5);
  assert.equal(SENSITIVITY_PRESETS.quiet.minPerMin, 50);
  assert.equal(sensitivityConfig({ ratio: 2.2, minPerMin: 30 }, "sensitive").ratio, 1.6);
  assert.equal(sensitivityConfig({}, "quiet").minPerMin, 50);
  assert.match(sensitivityLabel("quiet"), /조용/);
  assert.match(sensitivityLabel("normal"), /보통/);

  // 같은 숫자(1.8배·분당 24건)도 민감에서는 울고 보통에서는 조용하다.
  const numbers = summary({ chatPerMin: 24, baselinePerMin: 13, ratio: 1.8, questionShare: 0 });
  const now = 1_000_000;
  assert.equal(checkRealtime(numbers, { now }), null);
  assert.equal(checkRealtime(numbers, { now, config: sensitivityConfig({}, "sensitive") }).trigger, "spike");
  // 3.0배·분당 40건은 조용(3.5배·50건)에서는 아직 조용하다.
  const medium = summary({ chatPerMin: 40, baselinePerMin: 13, ratio: 3.0 });
  assert.equal(checkRealtime(medium, { now, config: sensitivityConfig({}, "quiet") }), null);
  assert.ok(checkRealtime(summary({ chatPerMin: 50, baselinePerMin: 14, ratio: 3.5 }), { now, config: sensitivityConfig({}, "quiet") }));
});

test("재시작 오탐 방지 — minWindows 기본 6칸(60초) 전에는 판단하지 않는다", () => {
  assert.equal(REALTIME_DEFAULTS.minWindows, 6);
  const now = 1_000_000;
  assert.equal(checkRealtime(summary({ windows: 5, chatPerMin: 500 }), { now }), null, "5칸까지는 무시");
  assert.ok(checkRealtime(summary({ windows: 6 }), { now }), "6칸부터 판단");
  // 설정으로 바꿀 수 있다.
  assert.ok(checkRealtime(summary({ windows: 3 }), { now, config: { minWindows: 3 } }));
  assert.equal(checkRealtime(summary({ windows: 9 }), { now, config: { minWindows: 10 } }), null);
});

test("방해금지 시간 — KST 시 기준, 자정을 넘겨도 되고 같으면 없음", () => {
  assert.deepEqual(normalizeQuietHours(1, 7), { start: 1, end: 7 });
  assert.equal(normalizeQuietHours(3, 3), null);
  assert.equal(normalizeQuietHours(-1, -1), null);
  assert.equal(normalizeQuietHours(24, 7), null);
  assert.equal(quietHoursOf({ quietStart: -1, quietEnd: -1 }), null);

  const guild = { quietStart: 1, quietEnd: 7 };
  const atKst = (h) => Date.parse(`2026-12-15T${String(h).padStart(2, "0")}:30:00+09:00`);
  assert.equal(isQuietAt(guild, atKst(0)), false);
  assert.equal(isQuietAt(guild, atKst(1)), true, "01:00 부터");
  assert.equal(isQuietAt(guild, atKst(6)), true);
  assert.equal(isQuietAt(guild, atKst(7)), false, "07:00 전까지");
  assert.equal(describeQuiet(guild), "01:00 ~ 07:00 (KST)");
  assert.equal(describeQuiet({ quietStart: -1, quietEnd: -1 }), "없음");

  // 23:00 ~ 07:00 — 자정을 넘기는 구간
  const wrap = { quietStart: 23, quietEnd: 7 };
  assert.equal(isQuietAt(wrap, atKst(23)), true);
  assert.equal(isQuietAt(wrap, atKst(2)), true);
  assert.equal(isQuietAt(wrap, atKst(12)), false);
  assert.equal(isQuietAt(wrap, atKst(7)), false);
});

test("멘션 — 없음/전체/here/서버장/역할과 allowed_mentions", () => {
  assert.equal(normalizeMentionType("이상"), "none");
  assert.deepEqual(
    MENTION_CHOICES.map((c) => c.value),
    ["none", "everyone", "here", "owner", "role"]
  );
  assert.equal(mentionFor({}).text, "");
  assert.deepEqual(mentionFor({ mention: "none" }).allowed, { parse: [] });
  assert.equal(mentionFor({ mention: "everyone" }).text, "@everyone");
  assert.deepEqual(mentionFor({ mention: "everyone" }).allowed, { parse: ["everyone"] });
  assert.equal(mentionFor({ mention: "here" }).text, "@here");
  assert.equal(mentionFor({ mention: "owner", mentionOwnerId: "12345" }).text, "<@12345>");
  assert.deepEqual(mentionFor({ mention: "owner", mentionOwnerId: "12345" }).allowed, { parse: ["users"], users: ["12345"] });
  assert.equal(mentionFor({ mention: "owner" }, { ownerId: "999" }).text, "<@999>", "저장 값이 없으면 넘긴 서버장 id");
  assert.equal(mentionFor({ mention: "owner" }).text, "", "서버장 id 도 없으면 멘션 없음");
  assert.equal(mentionFor({ mention: "role", mentionRoleId: "777" }).text, "<@&777>");
  assert.deepEqual(mentionFor({ mention: "role", mentionRoleId: "777" }).allowed, { parse: ["roles"], roles: ["777"] });
  assert.equal(mentionFor({ mention: "role" }).text, "", "역할 id 가 없으면 멘션 없음");

  const withMention = applyMention({ embeds: [{}] }, mentionFor({ mention: "everyone" }));
  assert.equal(withMention.content, "@everyone");
  assert.deepEqual(withMention.allowed_mentions, { parse: ["everyone"] });
  const plain = applyMention({ embeds: [{}] }, mentionFor({ mention: "none" }));
  assert.equal("content" in plain, false);
  assert.deepEqual(plain.allowed_mentions, { parse: [] });

  assert.equal(describeMention({ mention: "role", mentionRoleId: "777" }), "<@&777>");
  assert.equal(describeMention({}), "없음");
});

test("실시간 알림 — 민감도가 맞는 서버에만, 방해금지 서버는 조용히 건너뛴다", async () => {
  const store = createStore({ dir: tmpDir() });
  store.setGuild("1", { channelId: "111", members: "all", mode: "realtime_and_instant", sensitivity: "sensitive" });
  store.setGuild("2", { channelId: "222", members: "all", mode: "realtime_and_instant", sensitivity: "normal" });
  store.setGuild("3", { channelId: "333", members: "all", mode: "realtime_and_instant", sensitivity: "sensitive", quietStart: 1, quietEnd: 7 });
  const { client, sent } = fakeClient(["111", "222", "333"]);

  const noon = Date.parse("2026-12-15T12:00:00+09:00");
  const sensitive = await notifyRealtime({
    client,
    store,
    event: { member: tabi, session, summary: summary(), at: noon, sensitivity: "sensitive" },
  });
  assert.equal(sensitive, 2);
  assert.deepEqual(sent.map((s) => s.id).sort(), ["111", "333"].sort(), "민감 서버에만, 보통 서버(222)는 빠진다");

  // 새벽 3시 — 방해금지(1~7시)인 서버 3은 조용히 건너뛰고 1만 받는다.
  sent.length = 0;
  const dawn = Date.parse("2026-12-15T03:00:00+09:00");
  const atNight = await notifyRealtime({
    client,
    store,
    event: { member: tabi, session, summary: summary(), at: dawn, sensitivity: "sensitive" },
  });
  assert.equal(atNight, 1);
  assert.deepEqual(sent.map((s) => s.id), ["111"]);

  // 방해금지 중인 서버 3만 구독했다면 새벽에는 아무도 받지 않는다.
  sent.length = 0;
  const onlyQuiet = createStore({ dir: tmpDir() });
  onlyQuiet.setGuild("3", { channelId: "333", members: "all", mode: "realtime", sensitivity: "sensitive", quietStart: 1, quietEnd: 7 });
  const quietOnly = await notifyRealtime({
    client,
    store: onlyQuiet,
    event: { member: tabi, session, summary: summary(), at: dawn, sensitivity: "sensitive" },
  });
  assert.equal(quietOnly, 0);
  assert.equal(sent.length, 0);

  // 보통 알림은 보통 서버(2)에만 간다.
  const normal = await notifyRealtime({
    client,
    store,
    event: { member: tabi, session, summary: summary(), at: noon, sensitivity: "normal" },
  });
  assert.equal(normal, 1);
  assert.deepEqual(sent.map((s) => s.id), ["222"]);
});

test("실시간 알림 — 서버 멘션 설정을 allowed_mentions 와 함께 붙인다", async () => {
  const store = createStore({ dir: tmpDir() });
  store.setGuild("1", { channelId: "111", members: "all", mode: "realtime", mention: "everyone" });
  store.setGuild("2", { channelId: "222", members: "all", mode: "realtime", mention: "role", mentionRoleId: "555" });
  store.setGuild("3", { channelId: "333", members: "all", mode: "realtime" });
  const { client, sent } = fakeClient(["111", "222", "333"]);

  const count = await notifyRealtime({
    client,
    store,
    event: { member: tabi, session, summary: summary({ keywords: ["레전드", "미쳤다", "노래"] }), at: Date.now() },
  });
  assert.equal(count, 3);
  const byId = Object.fromEntries(sent.map((s) => [s.id, s.payload]));
  assert.equal(byId["111"].content, "@everyone");
  assert.deepEqual(byId["111"].allowed_mentions, { parse: ["everyone"] });
  assert.equal(byId["222"].content, "<@&555>");
  assert.deepEqual(byId["222"].allowed_mentions, { parse: ["roles"], roles: ["555"] });
  assert.equal("content" in byId["333"], false);
  assert.deepEqual(byId["333"].allowed_mentions, { parse: [] });
  assert.match(byId["111"].embeds[0].description, /💬 주요 반응 · 레전드 · 미쳤다 · 노래/);
});

test("방종 요약 — 방해금지 시간대에도 정상 발송하고 멘션을 붙인다", async () => {
  const store = createStore({ dir: tmpDir() });
  store.setGuild("1", { channelId: "111", members: "all", mode: "realtime_and_instant", quietStart: 1, quietEnd: 7, mention: "here" });
  const { client, sent } = fakeClient(["111"]);
  const count = await notifySession({ client, store, session: { ...session, id: "tabi:L1", notified: {} } });
  assert.equal(count, 1);
  assert.equal(sent[0].payload.content, "@here");
  assert.deepEqual(sent[0].payload.allowed_mentions, { parse: ["everyone"] });
  assert.ok(sent[0].payload.components[0].components[0].custom_id.startsWith("clip_timeline:"));
  assert.equal(store.getSession("tabi:L1"), null, "가짜 세션이라 저장소에는 없다");
});

test("저장소 — 민감도·멘션·방해금지가 재시작해도 남고, 예전 설정은 기본값으로 읽힌다", () => {
  const dir = tmpDir();
  // 예전 모양의 settings.json (새 필드 없음)
  fs.writeFileSync(
    path.join(dir, "settings.json"),
    JSON.stringify({
      version: 1,
      guilds: { "1": { channelId: "111", members: "all", mode: "realtime_and_instant" } },
      members: {},
      counters: {},
    })
  );
  const store = createStore({ dir });
  const old = store.guild("1");
  assert.equal(old.sensitivity, "normal");
  assert.equal(old.mention, "none");
  assert.equal(old.quietStart, -1);
  assert.equal(old.quietEnd, -1);

  store.setGuild("1", {
    channelId: "111",
    members: ["tabi"],
    mode: "realtime",
    sensitivity: "quiet",
    mention: "role",
    mentionRoleId: "555",
    quietStart: 1,
    quietEnd: 7,
  });
  store.flush({ force: true });
  const again = createStore({ dir });
  const row = again.guild("1");
  assert.equal(row.sensitivity, "quiet");
  assert.equal(row.mention, "role");
  assert.equal(row.mentionRoleId, "555");
  assert.equal(row.quietStart, 1);
  assert.equal(row.quietEnd, 7);
  // 역할 id 없이 역할 멘션은 멘션 없음으로 내린다.
  again.setGuild("2", { channelId: "222", members: "all", mention: "role" });
  assert.equal(again.guild("2").mention, "none");
});

test("저장소 — 화력 흐름(flow) 기록과 12시간 상한", () => {
  const store = createStore({ dir: tmpDir() });
  const start = store.startSession({ member: tabi, live: { liveId: "L1", openAt: 1_000_000 }, at: 1_000_000 });
  assert.deepEqual(start.flow, []);
  store.recordFlow(start.id, 30, 4);
  store.recordFlow(start.id, 35, 3);
  store.recordFlow(start.id, 120, 5);
  const flow = store.getSession(start.id).flow;
  assert.equal(flow[0], 7);
  assert.equal(flow[1], 0);
  assert.equal(flow[2], 5);
  // 12시간을 훨씬 넘어도 720칸을 넘기지 않는다.
  store.recordFlow(start.id, 20 * 3600, 9);
  assert.equal(store.getSession(start.id).flow.length, 720);
  assert.equal(store.getSession(start.id).flow[719], 9);
});
