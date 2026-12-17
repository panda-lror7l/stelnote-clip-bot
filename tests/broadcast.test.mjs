import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/store.js";
import { createHttpServer } from "../src/http.js";
import {
  broadcastTargets,
  buildBroadcastEmbed,
  readBroadcastSecret,
  secretMatches,
  runBroadcast,
  DEFAULT_BROADCAST_TITLE,
} from "../src/broadcast.js";

const SECRET = "test-broadcast-secret";
const GUILD_A = "1546731361757569125";
const GUILD_B = "1582058046543237354";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-broadcast-"));
}

/** 구독 2곳(서로 다른 채널)이 걸린 저장소. */
function storeWithTwoGuilds() {
  const store = createStore({ dir: tmpDir() });
  store.setGuild(GUILD_A, { channelId: "1550791266604818534", members: "all" });
  store.setGuild(GUILD_B, { channelId: "1582058047109599389", members: "all" });
  return store;
}

/** 채널로 보낸 것을 모으는 가짜 디스코드 클라이언트. */
function fakeClient({ failChannels = [] } = {}) {
  const sent = [];
  const channels = new Map();
  const client = {
    isReady: () => true,
    channels: {
      cache: new Map(),
      fetch: async (id) => {
        if (!channels.has(id)) channels.set(id, { id });
        return channels.get(id);
      },
    },
  };
  // channel.send 를 붙인다.
  const origFetch = client.channels.fetch;
  client.channels.fetch = async (id) => {
    const channel = await origFetch(id);
    channel.send = async (payload) => {
      if (failChannels.includes(String(id))) throw new Error("Missing Access");
      sent.push({ id: String(id), payload });
      return { id: "m1" };
    };
    return channel;
  };
  return { client, sent };
}

function setup({ secret = SECRET, client = null } = {}) {
  const store = storeWithTwoGuilds();
  const ctx = {
    store,
    collector: { status: () => ({ running: true, members: [], live: [], liveNames: [] }) },
    config: { version: "test", broadcastSecret: secret },
    startedAt: Date.now(),
    log: () => {},
    getClient: () => client,
    discordReady: () => Boolean(client),
  };
  const server = createHttpServer(ctx);
  return { server, store };
}

async function withServer(options, fn) {
  const { server, store } = setup(options);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    await fn({ base, store });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const post = (base, body, headers = {}) =>
  fetch(`${base}/broadcast`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

test("시크릿 읽기 — Bearer 를 먼저, 그다음 x-broadcast-secret", () => {
  assert.equal(readBroadcastSecret({ authorization: "Bearer abc" }), "abc");
  assert.equal(readBroadcastSecret({ authorization: "bearer  abc  " }), "abc");
  assert.equal(readBroadcastSecret({ authorization: "Basic abc" }), "");
  assert.equal(readBroadcastSecret({ "x-broadcast-secret": "xyz" }), "xyz");
  assert.equal(readBroadcastSecret({}), "");
});

test("시크릿 비교 — 같을 때만 true", () => {
  assert.equal(secretMatches("abc", "abc"), true);
  assert.equal(secretMatches("abc", "abd"), false);
  assert.equal(secretMatches("", ""), false);
  assert.equal(secretMatches("abc", ""), false);
});

test("보낼 채널 — 구독 2곳을 서버·채널로 센다", () => {
  const store = storeWithTwoGuilds();
  const { targets, guilds } = broadcastTargets(store);
  assert.equal(guilds, 2);
  assert.equal(targets.length, 2);
  assert.deepEqual(targets.map((t) => t.guildId).sort(), [GUILD_A, GUILD_B].sort());
});

test("보낼 채널 — 같은 채널이 두 번 걸려도 한 번만", () => {
  const store = createStore({ dir: tmpDir() });
  store.setGuild(GUILD_A, { channelId: "1550791266604818534" });
  store.setGuild(GUILD_B, { channelId: "1550791266604818534" });
  const { targets, guilds } = broadcastTargets(store);
  assert.equal(targets.length, 1);
  assert.equal(guilds, 2);
});

test("공지 임베드 — 제목 기본값·색·꼬리말", () => {
  const embed = buildBroadcastEmbed({ content: "본문", now: Date.parse("2026-12-15T17:20:00+09:00") });
  assert.equal(embed.title, DEFAULT_BROADCAST_TITLE);
  assert.equal(embed.description, "본문");
  assert.equal(embed.color, 0xa9e5ff);
  assert.match(embed.footer.text, /자동클립 수집 봇/);
  assert.match(embed.footer.text, /2026-12-15 17:20 KST/);
  assert.equal(embed.url, undefined);
});

test("본문이 비면 보내지 않는다", async () => {
  const out = await runBroadcast({ client: null, store: storeWithTwoGuilds(), content: "   " });
  assert.equal(out.status, 400);
  assert.equal(out.body.error, "content_required");
});

test("POST /broadcast — 시크릿이 없으면 401", async () => {
  await withServer({}, async ({ base }) => {
    const res = await post(base, { content: "공지", dryRun: true });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error, "unauthorized");
  });
});

test("POST /broadcast — 시크릿이 틀리면 401", async () => {
  await withServer({}, async ({ base }) => {
    const res = await post(base, { content: "공지", dryRun: true }, { "x-broadcast-secret": "nope" });
    assert.equal(res.status, 401);
  });
});

test("POST /broadcast — 서버에 시크릿이 없으면 503", async () => {
  await withServer({ secret: "" }, async ({ base }) => {
    const res = await post(base, { content: "공지", dryRun: true }, { "x-broadcast-secret": SECRET });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error, "broadcast_disabled");
  });
});

test("POST /broadcast — dryRun 은 세기만 하고 아무 데도 보내지 않는다", async () => {
  const { client, sent } = fakeClient();
  await withServer({ client }, async ({ base }) => {
    const res = await post(base, { content: "공지 본문", dryRun: true }, { authorization: `Bearer ${SECRET}` });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.dryRun, true);
    assert.equal(body.total, 2);
    assert.equal(body.guilds, 2);
    assert.equal(body.channels.length, 2);
    assert.equal(sent.length, 0);
  });
});

test("POST /broadcast — 실제 발송은 채널마다 한 번, 결과에 성공 수", async () => {
  const { client, sent } = fakeClient();
  await withServer({ client }, async ({ base }) => {
    const res = await post(
      base,
      { title: "점검 안내", content: "오늘 밤 점검합니다." },
      { "x-broadcast-secret": SECRET }
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.dryRun, false);
    assert.equal(body.total, 2);
    assert.equal(body.sent, 2);
    assert.equal(body.failed, 0);
    assert.equal(sent.length, 2);
    const first = sent[0].payload.embeds[0];
    assert.equal(first.title, "점검 안내");
    assert.equal(first.description, "오늘 밤 점검합니다.");
    assert.deepEqual(sent[0].payload.allowed_mentions, { parse: [] });
  });
});

test("POST /broadcast — 한 채널이 실패해도 나머지는 보낸다", async () => {
  const { client, sent } = fakeClient({ failChannels: ["1550791266604818534"] });
  await withServer({ client }, async ({ base }) => {
    const body = await (await post(base, { content: "공지" }, { "x-broadcast-secret": SECRET })).json();
    assert.equal(body.sent, 1);
    assert.equal(body.failed, 1);
    assert.equal(body.failures[0].channelId, "1550791266604818534");
    assert.match(body.failures[0].error, /Missing Access/);
    assert.equal(sent.length, 1);
  });
});

test("POST /broadcast — 디스코드가 안 붙었으면 503", async () => {
  await withServer({ client: null }, async ({ base }) => {
    const res = await post(base, { content: "공지" }, { "x-broadcast-secret": SECRET });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error, "discord_not_ready");
    assert.equal(body.total, 2);
  });
});

test("POST /broadcast — 본문이 비면 400, 잘못된 JSON 이면 400", async () => {
  await withServer({}, async ({ base }) => {
    const empty = await post(base, { content: "" }, { "x-broadcast-secret": SECRET });
    assert.equal(empty.status, 400);
    assert.equal((await empty.json()).error, "content_required");

    const bad = await fetch(`${base}/broadcast`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-broadcast-secret": SECRET },
      body: "{ not json",
    });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error, "bad_json");
  });
});

test("GET /broadcast 는 405", async () => {
  await withServer({}, async ({ base }) => {
    const res = await fetch(`${base}/broadcast`);
    assert.equal(res.status, 405);
  });
});

// ---------- /서버현황 — 서버별 멘션 설정(guildMentions) ----------

test("guildMentions — 하이라이트 멘션·봇 공지 멘션·받지 않기를 서버별로 돌려준다", async () => {
  const store = createStore({ dir: tmpDir() });
  store.setGuild(GUILD_A, {
    channelId: "1550791266604818534",
    mention: "role",
    mentionRoleId: "777",
    mentionRoleName: "클립 알림",
  });
  store.setGuild(GUILD_B, { channelId: "1582058047109599389" });
  store.setAnnouncement(GUILD_B, { enabled: true, channelId: "1582058047109599389", mention: "here" });
  store.setAnnouncement("1599999999999999999", { enabled: false });

  const out = await runBroadcast({ client: null, store, content: "공지", dryRun: true });
  assert.equal(out.status, 200);
  const mentions = out.body.guildMentions;
  assert.deepEqual(mentions[GUILD_A].highlight, { mention: "role", mentionRoleId: "777", mentionRoleName: "클립 알림" });
  assert.equal(mentions[GUILD_A].announce, null, "봇 공지를 한 번도 안 정한 서버");
  assert.equal(mentions[GUILD_B].highlight.mention, "none", "멘션을 안 고른 서버는 없음");
  assert.deepEqual(mentions[GUILD_B].announce, { enabled: true, mention: "here", mentionRoleId: "", mentionRoleName: "" });
  assert.equal(mentions["1599999999999999999"].announce.enabled, false, "받지 않기를 고른 서버도 함께");
  assert.equal(mentions["1599999999999999999"].highlight, null);
});

test("POST /broadcast dryRun 응답에 guildMentions 가 실린다", async () => {
  await withServer({}, async ({ base, store }) => {
    store.setGuild(GUILD_A, { channelId: "1550791266604818534", mention: "everyone" });
    const res = await post(base, { content: "공지", dryRun: true }, { "x-broadcast-secret": SECRET });
    const body = await res.json();
    assert.equal(body.guildMentions[GUILD_A].highlight.mention, "everyone");
  });
});

test("/하이라이트 설정·/봇 공지받기 — 역할 이름도 함께 저장한다", () => {
  const store = createStore({ dir: tmpDir() });
  store.setGuild(GUILD_A, {
    channelId: "1550791266604818534",
    mention: "role",
    mentionRoleId: "777",
    mentionRoleName: "클립 알림",
  });
  assert.equal(store.guild(GUILD_A).mentionRoleName, "클립 알림");

  // 방해금지를 켜고 꺼도 멘션·역할 이름이 그대로 남는다.
  const base = { ...store.guild(GUILD_A), quietStart: 1, quietEnd: 8 };
  store.setGuild(GUILD_A, base);
  assert.equal(store.guild(GUILD_A).mentionRoleName, "클립 알림");

  // 멘션을 @here 로 바꾸면 역할 이름은 비운다.
  store.setGuild(GUILD_A, { ...base, mention: "here", mentionRoleId: "", mentionRoleName: "" });
  assert.equal(store.guild(GUILD_A).mentionRoleName, "");

  store.setAnnouncement(GUILD_B, {
    enabled: true,
    channelId: "1582058047109599389",
    mention: "role",
    mentionRoleId: "888",
    mentionRoleName: "공지 알림",
  });
  assert.equal(store.announcement(GUILD_B).mentionRoleName, "공지 알림");
});
