import test from "node:test";
import assert from "node:assert/strict";
import {
  CONNECTION_GRACE_MS,
  LOGIN_RETRY_MS,
  checkConnection,
  forgetGuild,
  isFatalLoginError,
  loginRetryDelay,
  loginUntilReady,
  pruneOrphanGuilds,
  clipPresencePayload,
  DEFAULT_PRESENCE,
} from "../src/discord.js";
import { ActivityType } from "discord.js";

const TOKEN = "test-token";

/** login 이 정해진 순서대로 성공·실패하는 가짜 클라이언트. */
function fakeClient({ fails = 0, error = () => Object.assign(new Error("Connect Timeout Error"), { code: "ETIMEDOUT" }), ready = false } = {}) {
  let left = fails;
  const calls = { login: 0, destroy: 0 };
  return {
    calls,
    async login(token) {
      calls.login += 1;
      assert.equal(token, TOKEN);
      if (left > 0) {
        left -= 1;
        throw error();
      }
      return token;
    },
    destroy() {
      calls.destroy += 1;
    },
    isReady() {
      return ready;
    },
  };
}

function recorder() {
  const waits = [];
  return {
    waits,
    wait: async (ms) => {
      waits.push(ms);
    },
  };
}

function quiet() {
  const lines = [];
  return { lines, log: (line) => lines.push(String(line)) };
}

test("재시도 간격은 15초에서 시작해 5분에서 멈춘다", () => {
  assert.deepEqual(LOGIN_RETRY_MS, [15000, 30000, 60000, 120000, 300000]);
  assert.equal(loginRetryDelay(0), 15000);
  assert.equal(loginRetryDelay(1), 30000);
  assert.equal(loginRetryDelay(2), 60000);
  assert.equal(loginRetryDelay(3), 120000);
  assert.equal(loginRetryDelay(4), 300000);
  assert.equal(loginRetryDelay(9), 300000);
  assert.equal(loginRetryDelay(-1), 15000);
  assert.equal(loginRetryDelay("2"), 60000);
});

test("토큰 오류만 다시 시도하지 않는 오류로 본다", () => {
  assert.equal(isFatalLoginError(Object.assign(new Error("An invalid token was provided."), { status: 401 })), true);
  assert.equal(isFatalLoginError(Object.assign(new Error("Missing Access"), { status: 403 })), true);
  assert.equal(isFatalLoginError(new Error("TokenInvalid: invalid token")), true);
  assert.equal(isFatalLoginError(Object.assign(new Error("getaddrinfo ENOTFOUND discord.com"), { code: "ENOTFOUND" })), false);
  assert.equal(isFatalLoginError(new Error("Connect Timeout Error (attempted address: discord.com:443)")), false);
  assert.equal(isFatalLoginError(null), false);
});

test("두 번 실패한 뒤 붙으면 간격을 늘려 가며 다시 시도한다", async () => {
  const client = fakeClient({ fails: 2 });
  const { waits, wait } = recorder();
  const state = {};
  const { log } = quiet();

  const ok = await loginUntilReady({ client, token: TOKEN, log, wait, state });

  assert.equal(ok, true);
  assert.equal(client.calls.login, 3);
  assert.deepEqual(waits, [15000, 30000]);
  assert.equal(state.connected, true);
  assert.equal(state.loginAttempts, 3);
  assert.equal(state.lastLoginError, "");
});

test("실패는 상태에 남고 마지막에는 성공으로 지워진다", async () => {
  const client = fakeClient({ fails: 1 });
  const { wait } = recorder();
  const state = {};
  const { log, lines } = quiet();

  await loginUntilReady({ client, token: TOKEN, log, wait, state });

  assert.equal(state.connected, true);
  assert.equal(state.lastLoginError, "");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /로그인하지 못했어요 — Connect Timeout Error/);
  assert.match(lines[0], /15초 뒤 다시 시도/);
});

test("토큰이 틀리면 한 번만 시도하고 그친다", async () => {
  const client = fakeClient({ fails: 99, error: () => Object.assign(new Error("An invalid token was provided."), { status: 401 }) });
  const { waits, wait } = recorder();
  const state = {};
  const { log, lines } = quiet();

  const ok = await loginUntilReady({ client, token: TOKEN, log, wait, state });

  assert.equal(ok, false);
  assert.equal(client.calls.login, 1);
  assert.deepEqual(waits, []);
  assert.equal(state.connected, false);
  assert.match(state.lastLoginError, /invalid token/);
  assert.match(lines.join("\n"), /토큰이 올바르지 않아 다시 시도하지 않아요/);
});

test("한 번만 시도하라고 하면 실패에서 그친다", async () => {
  const client = fakeClient({ fails: 1 });
  const { waits, wait } = recorder();
  const { log } = quiet();

  const ok = await loginUntilReady({ client, token: TOKEN, log, wait, state: null, attempts: 1 });

  assert.equal(ok, false);
  assert.equal(client.calls.login, 1);
  assert.deepEqual(waits, []);
});

test("연결돼 있으면 그대로 두고 끊김 시계를 지운다", async () => {
  const client = fakeClient({ ready: true });
  const down = { since: 1234 };
  const state = { connected: false };

  const result = await checkConnection({ client, token: TOKEN, down, state, log: () => {} });

  assert.equal(result, "ready");
  assert.equal(down.since, 0);
  assert.equal(state.connected, true);
  assert.equal(client.calls.login, 0);
});

test("막 끊긴 직후에는 기다린다(디스코드 라이브러리가 스스로 다시 붙을 시간)", async () => {
  const client = fakeClient({ ready: false });
  const down = { since: 0 };
  let now = 1_000_000;

  const first = await checkConnection({ client, token: TOKEN, down, state: null, now: () => now, log: () => {} });
  assert.equal(first, "grace");
  assert.equal(down.since, now);

  now += CONNECTION_GRACE_MS - 1000;
  const second = await checkConnection({ client, token: TOKEN, down, state: null, now: () => now, log: () => {} });
  assert.equal(second, "grace");
  assert.equal(client.calls.destroy, 0);
  assert.equal(client.calls.login, 0);
});

test("오래 끊겨 있으면 클라이언트를 정리하고 새로 로그인한다", async () => {
  const client = fakeClient({ ready: false });
  const down = { since: 0 };
  const state = {};
  const { waits, wait } = recorder();
  const { log, lines } = quiet();
  let now = 1_000_000;

  await checkConnection({ client, token: TOKEN, down, state, now: () => now, log, wait });
  now += CONNECTION_GRACE_MS + 1000;
  const result = await checkConnection({ client, token: TOKEN, down, state, now: () => now, log, wait });

  assert.equal(result, "reconnected");
  assert.equal(client.calls.destroy, 1);
  assert.equal(client.calls.login, 1);
  assert.equal(down.since, 0);
  assert.deepEqual(waits, []);
  assert.match(lines.join("\n"), /연결이 없어 다시 로그인해 볼게요/);
});

test("다시 로그인도 실패하면 다음 차례에 또 시도한다", async () => {
  const client = fakeClient({ fails: 1, ready: false });
  const down = { since: 0 };
  const { wait } = recorder();
  let now = 1_000_000;

  await checkConnection({ client, token: TOKEN, down, state: null, now: () => now, log: () => {}, wait });
  now += CONNECTION_GRACE_MS + 1000;
  const failed = await checkConnection({ client, token: TOKEN, down, state: null, now: () => now, log: () => {}, wait });
  assert.equal(failed, "failed");
  assert.equal(client.calls.destroy, 1);

  now += 60 * 1000;
  const again = await checkConnection({ client, token: TOKEN, down, state: null, now: () => now, log: () => {}, wait });
  assert.equal(again, "reconnected");
  assert.equal(client.calls.destroy, 2);
  assert.equal(client.calls.login, 2);
});

test("연결 확인이 겹쳐도 로그인은 한 번만 한다", async () => {
  const client = fakeClient({ ready: false });
  const down = { since: 0 };
  let release;
  const wait = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const now = () => 2_000_000;
  down.since = 1;
  down.reconnecting = true;

  const result = await checkConnection({ client, token: TOKEN, down, state: null, now, log: () => {}, wait });

  assert.equal(result, "reconnecting");
  assert.equal(client.calls.login, 0);
  assert.equal(typeof release, "undefined");
});

/** 실제 store 처럼 길드 설정을 들고 있는 작은 가짜 저장소. */
function guildStore(ids) {
  const rows = new Map(ids.map((id) => [String(id), { channelId: "111", members: "all", mode: "instant" }]));
  const calls = { flush: 0 };
  return {
    calls,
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
    left() {
      return [...rows.keys()];
    },
  };
}

test("붙을 때 — 봇이 나간 서버의 설정만 지우고 로그를 남긴다", () => {
  const store = guildStore(["1", "479200918093430794"]);
  const { lines, log } = quiet();
  // ready.guilds.cache 처럼 keys() 를 가진 Map
  const cache = new Map([["1", {}]]);

  const removed = pruneOrphanGuilds({ store, guilds: cache, log });

  assert.deepEqual(removed, ["479200918093430794"]);
  assert.deepEqual(store.left(), ["1"]);
  assert.match(lines.join("\n"), /\[clip\] 미참여 서버 설정 정리 — 길드 479200918093430794/);
  assert.equal(store.calls.flush, 1, "정리한 뒤 바로 디스크에 남긴다");
});

test("붙을 때 — 나간 서버가 없으면 아무것도 지우지 않는다", () => {
  const store = guildStore(["1", "2"]);
  const { lines, log } = quiet();
  const removed = pruneOrphanGuilds({ store, guilds: new Map([["1", {}], ["2", {}]]), log });

  assert.deepEqual(removed, []);
  assert.deepEqual(store.left(), ["1", "2"]);
  assert.equal(lines.length, 0);
  assert.equal(store.calls.flush, 0);
});

test("서버에서 나가면 그 서버 설정을 지우고 로그를 남긴다", () => {
  const store = guildStore(["1", "2"]);
  const { lines, log } = quiet();

  assert.equal(forgetGuild({ store, guild: { id: "2" }, log }), true);
  assert.deepEqual(store.left(), ["1"]);
  assert.match(lines.join("\n"), /\[clip\] 서버 이탈로 설정 정리 — 길드 2/);
  assert.equal(store.calls.flush, 1);

  // 설정이 없던 서버는 지울 것도, 로그도 없다.
  assert.equal(forgetGuild({ store, guild: { id: "2" }, log }), false);
  assert.equal(lines.length, 1);
  assert.equal(forgetGuild({ store, guild: null, log }), false);
});

test("clipPresencePayload — 기본 문구와 동적 상태(사용자 지정 state 포함)", () => {
  assert.deepEqual(clipPresencePayload(null), {
    status: "online",
    activities: [{ name: DEFAULT_PRESENCE, type: ActivityType.Watching }],
  });
  assert.equal(DEFAULT_PRESENCE, "치지직 하이라이트 감시 중");
  assert.deepEqual(clipPresencePayload({ name: "클립 수집 중", type: ActivityType.Playing }), {
    status: "online",
    activities: [{ name: "클립 수집 중", type: ActivityType.Playing }],
  });
  assert.deepEqual(clipPresencePayload({ name: "Custom Status", type: ActivityType.Custom, state: "내 문구" }), {
    status: "online",
    activities: [{ name: "Custom Status", type: ActivityType.Custom, state: "내 문구" }],
  });
  assert.equal(clipPresencePayload({ name: "  " }).activities[0].name, DEFAULT_PRESENCE);
});
