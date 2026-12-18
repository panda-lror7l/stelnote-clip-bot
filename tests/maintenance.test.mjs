import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  DEFAULT_MAINTENANCE_URL,
  MAINTENANCE_ALL,
  MAINTENANCE_BOT_ID,
  MAINTENANCE_COLOR,
  canonicalMaintenanceKey,
  commandQueryOf,
  createMaintenanceClient,
  findMaintenanceLock,
  maintenanceKey,
  maintenanceNoticeEmbed,
  normalizeMaintenanceState,
  replyIfUnderMaintenance,
} from "../src/maintenance.js";
import { createConfig } from "../src/config.js";

const NOW = Date.parse("2026-12-19T00:00:00+09:00");

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

function stateResponse(locked = {}, { all = false } = {}) {
  const map = {};
  for (const [name, value] of Object.entries(locked)) {
    map[name] = typeof value === "string" ? { message: value, since: NOW } : value;
  }
  return jsonResponse({ ok: true, all, locked: map, features: Object.keys(map), updatedAt: NOW });
}

function fakeInteraction({ commandName = "", sub = null, optionsData = [] } = {}) {
  const replies = [];
  return {
    commandName,
    replies,
    options: {
      data: optionsData,
      getSubcommand(required = true) {
        if (required && !sub) throw new Error("no subcommand");
        return sub;
      },
    },
    async reply(payload) {
      replies.push(payload);
      return payload;
    },
  };
}

test("잠금 이름은 '/'·공백·대소문자를 가리지 않고, 영어 별칭도 같은 이름으로 본다", () => {
  assert.equal(maintenanceKey("/봇 공지받기"), "봇공지받기");
  assert.equal(maintenanceKey(" 하이라이트  설정 "), "하이라이트설정");
  assert.equal(canonicalMaintenanceKey("all"), "전체");
  assert.equal(canonicalMaintenanceKey("highlight"), "하이라이트");
  assert.equal(canonicalMaintenanceKey("report"), "제보");
  assert.equal(canonicalMaintenanceKey("dashboard"), "대시보드");
});

test("normalizeMaintenanceState — 망가진 값은 빈 잠금, all:true 도 전체 잠금으로 받는다", () => {
  assert.deepEqual(normalizeMaintenanceState(null), { locked: {} });
  assert.deepEqual(normalizeMaintenanceState("not json"), { locked: {} });
  const state = normalizeMaintenanceState({
    ok: true,
    all: false,
    locked: { "봇 공지받기": { message: "공지받기 점검 중", since: 10 }, "하이라이트  설정": { message: "" } },
    updatedAt: 10,
  });
  assert.deepEqual(state.locked["봇공지받기"], { feature: "봇 공지받기", message: "공지받기 점검 중", since: 10, bot: "all" });
  assert.equal(state.locked["하이라이트설정"].message, DEFAULT_MAINTENANCE_MESSAGE);
  const all = normalizeMaintenanceState({ ok: true, all: true, locked: {}, updatedAt: 5 });
  assert.equal(findMaintenanceLock(all, { name: "제보" }).feature, MAINTENANCE_ALL);
});

test("findMaintenanceLock — 서브커맨드 이름 · 앞 이름 · 전체 순으로 걸린다", () => {
  const sub = normalizeMaintenanceState({ locked: { "하이라이트 설정": { message: "설정만 점검 중", since: NOW } } });
  assert.equal(findMaintenanceLock(sub, { name: "하이라이트", sub: "설정" }).feature, "하이라이트 설정");
  assert.equal(findMaintenanceLock(sub, { name: "하이라이트", sub: "보기" }), null);

  const base = normalizeMaintenanceState({ locked: { 하이라이트: { message: "하이라이트 점검 중", since: NOW } } });
  assert.equal(findMaintenanceLock(base, { name: "하이라이트", sub: "보기" }).message, "하이라이트 점검 중");
  assert.equal(findMaintenanceLock(base, { name: "하이라이트", sub: "내설정" }).feature, "하이라이트");
  assert.equal(findMaintenanceLock(base, { name: "대시보드" }), null);

  const bot = normalizeMaintenanceState({ locked: { "봇 공지받기": { message: "공지받기 점검 중", since: NOW } } });
  const hit = findMaintenanceLock(bot, { name: "봇", sub: "공지받기" });
  assert.equal(hit.feature, "봇 공지받기");
  assert.equal(hit.command, "봇 공지받기");
  assert.equal(findMaintenanceLock(bot, { name: "봇", sub: "다른것" }), null);

  const all = normalizeMaintenanceState({ locked: { 전체: { message: "전체 점검", since: NOW } } });
  assert.equal(findMaintenanceLock(all, { name: "제보" }).feature, MAINTENANCE_ALL);
  assert.equal(findMaintenanceLock(all, { name: "대시보드" }).message, "전체 점검");
});

test("maintenanceNoticeEmbed — 🛠️ 잠시 점검 중이에요 임베드(노란색)와 점검 범위", () => {
  const one = maintenanceNoticeEmbed({ feature: "하이라이트", command: "하이라이트", message: "잠시 하이라이트 점검 중이에요" });
  assert.equal(one.title, "🛠️ 잠시 점검 중이에요");
  assert.equal(one.description, "잠시 하이라이트 점검 중이에요");
  assert.equal(one.color, MAINTENANCE_COLOR);
  assert.match(one.fields[0].value, /\/하이라이트/);
  const all = maintenanceNoticeEmbed({ feature: MAINTENANCE_ALL, message: "" });
  assert.equal(all.description, DEFAULT_MAINTENANCE_MESSAGE);
  assert.match(all.fields[0].value, /전체 기능/);
});

test("normalizeMaintenanceState — 봇별(bots) 응답에서 전체 봇 + 자동클립 수집 잠금만 남긴다", () => {
  assert.equal(MAINTENANCE_BOT_ID, "clip");
  const state = normalizeMaintenanceState({
    ok: true,
    all: false,
    locked: {},
    bots: {
      all: { 제보: { message: "전체 봇 제보", since: 100 } },
      panda: { 제보: { message: "판다 제보", since: 200 }, 상태: { message: "판다 상태", since: 200 } },
      stelnote: { "봇 공지받기": { message: "스텔노트만 공지 점검", since: 300 }, 전체: { message: "스텔노트 전체", since: 300 } },
      clip: { 하이라이트: { message: "클립만 하이라이트 점검", since: 400 }, 제보: { message: "클립 제보 점검", since: 400 } },
    },
    updatedAt: 400,
  });
  assert.equal(state.locked["하이라이트"].message, "클립만 하이라이트 점검");
  assert.equal(state.locked["하이라이트"].bot, "clip");
  assert.equal(state.locked["제보"].message, "클립 제보 점검", "클립 전용이 전체 봇 제보보다 먼저");
  assert.equal(state.locked["제보"].bot, "clip");
  assert.equal(state.locked["봇공지받기"], undefined, "스텔노트 전용은 무시");
  assert.equal(state.locked["전체"], undefined, "스텔노트 전용 전체 잠금은 무시");
  assert.equal(findMaintenanceLock(state, { name: "대시보드" }), null);
  assert.equal(findMaintenanceLock(state, { name: "하이라이트", sub: "보기" }).feature, "하이라이트");
  // 다른 봇을 지정해 정규화하면 그 봇 기준
  const asStel = normalizeMaintenanceState({ bots: { all: { 제보: { message: "전체 봇 제보" } }, stelnote: { 전체: { message: "스텔노트 전체" } } } }, "stelnote");
  assert.equal(findMaintenanceLock(asStel, { name: "대시보드" }).feature, MAINTENANCE_ALL);
  assert.equal(findMaintenanceLock(asStel, { name: "대시보드" }).bot, "stelnote");
  // 예전 모양(locked 만 있음)은 전체 봇 대상으로 읽는다
  const legacy = normalizeMaintenanceState({ locked: { 제보: { message: "옛 형식 제보" } } });
  assert.equal(findMaintenanceLock(legacy, { name: "제보" }).message, "옛 형식 제보");
  assert.equal(findMaintenanceLock(legacy, { name: "제보" }).bot, "all");
});

test("normalizeMaintenanceState — locked 안의 봇 접두사 키도 범위대로 걸러낸다", () => {
  const state = normalizeMaintenanceState({
    locked: {
      "panda:제보": { message: "판다 제보" },
      "stelnote:하이라이트": { message: "스텔노트 하이라이트" },
      "clip:하이라이트": { message: "클립 하이라이트" },
      대시보드: { message: "공통 대시보드" },
    },
  });
  assert.equal(state.locked["하이라이트"].message, "클립 하이라이트");
  assert.equal(state.locked["대시보드"].message, "공통 대시보드");
  assert.equal(state.locked["제보"], undefined);
});

test("replyIfUnderMaintenance — 스텔노트·판다 전용 잠금은 클립봇을 막지 않는다", async () => {
  const response = jsonResponse({
    ok: true,
    all: false,
    locked: {},
    bots: {
      all: {},
      panda: { 하이라이트: { message: "판다만 하이라이트", since: NOW } },
      stelnote: { 전체: { message: "스텔노트 전체 점검", since: NOW } },
      clip: { 하이라이트: { message: "클립만 하이라이트 점검 중", since: NOW } },
    },
    updatedAt: NOW,
  });
  const client = createMaintenanceClient({ now: () => NOW, fetchImpl: async () => response });
  const blocked = fakeInteraction({ commandName: "하이라이트", sub: "설정" });
  assert.equal(await replyIfUnderMaintenance({ interaction: blocked, maintenance: client }), true);
  assert.equal(blocked.replies[0].embeds[0].description, "클립만 하이라이트 점검 중");
  // 하이라이트만 있고 전체 잠금은 없으므로 /제보·/대시보드는 그대로
  assert.equal(await replyIfUnderMaintenance({ interaction: fakeInteraction({ commandName: "제보" }), maintenance: client }), false);
  assert.equal(await replyIfUnderMaintenance({ interaction: fakeInteraction({ commandName: "대시보드" }), maintenance: client }), false);
});

test("commandQueryOf — commandName 과 서브커맨드(없으면 빈 문자열)를 꺼낸다", () => {
  assert.deepEqual(commandQueryOf(fakeInteraction({ commandName: "하이라이트", sub: "설정" })), { name: "하이라이트", sub: "설정" });
  assert.deepEqual(commandQueryOf(fakeInteraction({ commandName: "제보" })), { name: "제보", sub: "" });
  assert.deepEqual(commandQueryOf(fakeInteraction({ commandName: "봇", sub: "공지받기" })), { name: "봇", sub: "공지받기" });
  // getSubcommand 가 없는 가짜 상호작용은 options.data 의 서브커맨드(type 1)로 읽는다
  assert.deepEqual(commandQueryOf({ commandName: "하이라이트", options: { data: [{ name: "보기", type: 1 }] } }), { name: "하이라이트", sub: "보기" });
});

test("createMaintenanceClient — TTL 동안 캐시하고, 지나면 다시 읽는다", async () => {
  let calls = 0;
  let clock = NOW;
  const client = createMaintenanceClient({
    url: "https://maintenance.test/api/maintenance",
    ttlMs: 15000,
    now: () => clock,
    fetchImpl: async (url) => {
      calls += 1;
      assert.equal(url, "https://maintenance.test/api/maintenance");
      return stateResponse({ 하이라이트: "하이라이트 점검 중" });
    },
  });
  const first = await client.lockFor({ name: "하이라이트", sub: "보기" });
  assert.equal(first.message, "하이라이트 점검 중");
  clock += 10000;
  const second = await client.lockFor({ name: "하이라이트" });
  assert.equal(second.feature, "하이라이트");
  assert.equal(calls, 1, "15초 안에는 다시 부르지 않는다");
  clock += 6000;
  await client.lockFor({ name: "대시보드" });
  assert.equal(calls, 2, "TTL 이 지나면 다시 읽는다");
});

test("createMaintenanceClient — 동시에 불러도 한 번만 읽고, 실패·시간 초과는 잠금 없음(fail-open)", async () => {
  let calls = 0;
  const client = createMaintenanceClient({
    ttlMs: 15000,
    now: () => NOW,
    fetchImpl: async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return stateResponse({ 제보: "제보 점검 중" });
    },
  });
  const [a, b] = await Promise.all([client.lockFor({ name: "제보" }), client.lockFor({ name: "대시보드" })]);
  assert.equal(calls, 1, "겹친 조회는 한 번으로 합친다");
  assert.equal(a.feature, "제보");
  assert.equal(b, null);

  const logs = [];
  const failed = createMaintenanceClient({
    now: () => NOW,
    ttlMs: 15000,
    log: (line) => logs.push(String(line)),
    fetchImpl: async () => jsonResponse({ ok: false }, 500),
  });
  assert.equal(await failed.lockFor({ name: "제보" }), null);
  assert.equal(await failed.lockFor({ name: "제보" }), null);
  assert.equal(logs.length, 0, "500 은 오류 로그 없이 조용히 통과");

  const down = createMaintenanceClient({
    now: () => NOW,
    fetchImpl: async () => {
      throw new Error("network down");
    },
  });
  assert.equal(await down.lockFor({ name: "제보" }), null);

  const hanging = createMaintenanceClient({
    now: () => NOW,
    timeoutMs: 15,
    fetchImpl: (url, init) =>
      new Promise((resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
  });
  assert.equal(await hanging.lockFor({ name: "제보" }), null, "1.5초(여기선 15ms) 안에 답이 없으면 통과");
  assert.equal(DEFAULT_MAINTENANCE_URL, "https://tabi-my-bot.stelnote.workers.dev/api/maintenance");
});

test("replyIfUnderMaintenance — 잠긴 커맨드는 ephemeral 안내로 답하고 true, 아니면 false", async () => {
  const client = createMaintenanceClient({
    now: () => NOW,
    fetchImpl: async () => stateResponse({ "하이라이트 설정": "지금은 하이라이트 설정을 점검 중이에요" }),
  });
  const blocked = fakeInteraction({ commandName: "하이라이트", sub: "설정" });
  const handled = await replyIfUnderMaintenance({ interaction: blocked, maintenance: client });
  assert.equal(handled, true);
  assert.equal(blocked.replies.length, 1);
  assert.equal(blocked.replies[0].ephemeral, true);
  assert.equal(blocked.replies[0].embeds[0].title, "🛠️ 잠시 점검 중이에요");
  assert.equal(blocked.replies[0].embeds[0].description, "지금은 하이라이트 설정을 점검 중이에요");

  const open = fakeInteraction({ commandName: "하이라이트", sub: "보기" });
  assert.equal(await replyIfUnderMaintenance({ interaction: open, maintenance: client }), false);
  assert.equal(open.replies.length, 0, "잠금이 없으면 평소대로 처리하게 둔다");

  // 전체 잠금 — 서브커맨드가 없는 /제보·/대시보드 도 막힌다
  const allClient = createMaintenanceClient({ now: () => NOW, fetchImpl: async () => stateResponse({}, { all: true }) });
  for (const interaction of [fakeInteraction({ commandName: "제보" }), fakeInteraction({ commandName: "대시보드" })]) {
    assert.equal(await replyIfUnderMaintenance({ interaction, maintenance: allClient }), true);
    assert.equal(interaction.replies[0].embeds[0].fields[0].value.includes("전체 기능"), true);
  }

  // 점검 서버가 죽어 있으면 막지 않는다(fail-open)
  const broken = createMaintenanceClient({
    now: () => NOW,
    fetchImpl: async () => {
      throw new Error("down");
    },
  });
  const still = fakeInteraction({ commandName: "하이라이트", sub: "설정" });
  assert.equal(await replyIfUnderMaintenance({ interaction: still, maintenance: broken }), false);
  assert.equal(still.replies.length, 0);
  // maintenance 가 없으면 늘 통과
  assert.equal(await replyIfUnderMaintenance({ interaction: still, maintenance: null }), false);
});

test("설정 — MAINTENANCE_URL·TTL·타임아웃 기본값과 환경변수", () => {
  const plain = createConfig({});
  assert.equal(plain.maintenance.url, "https://tabi-my-bot.stelnote.workers.dev/api/maintenance");
  assert.equal(plain.maintenance.ttlMs, 15000);
  assert.equal(plain.maintenance.timeoutMs, 1500);
  const custom = createConfig({ MAINTENANCE_URL: "https://custom.test/api/maintenance", MAINTENANCE_TTL_MS: "5000", MAINTENANCE_TIMEOUT_MS: "800" });
  assert.equal(custom.maintenance.url, "https://custom.test/api/maintenance");
  assert.equal(custom.maintenance.ttlMs, 5000);
  assert.equal(custom.maintenance.timeoutMs, 800);
});
