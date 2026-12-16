import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startClipBot } from "../src/start.js";

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-start-"));
}

/** 치지직 대신 답하는 가짜 fetch — 아무도 방송 중이 아니다. */
function fakeFetch() {
  return Promise.resolve(
    new Response(JSON.stringify({ code: 200, content: { status: "CLOSE" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  );
}

/** 서버가 열릴 때까지 조금씩 다시 부른다. */
async function getJson(url, tries = 40) {
  let lastError = null;
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(url);
      return { status: res.status, body: await res.json() };
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  throw lastError;
}

test("startClipBot — 상태 서버를 열고 /health·/live-stats 에 답한다", async () => {
  const port = 25200 + Math.floor(Math.random() * 400);
  const base = `http://127.0.0.1:${port}`;
  const logs = [];
  const bot = startClipBot({
    env: { PORT: String(port), DATA_DIR: tmpDir(), POLL_MS: "600000" },
    log: (...args) => logs.push(args.join(" ")),
    fetchImpl: fakeFetch,
  });

  try {
    const health = await getJson(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    assert.equal(health.body.collector.members, 15, "15명을 감시한다");
    assert.equal(health.body.collector.running, true);
    assert.equal(health.body.discord, false, "토큰이 없으면 디스코드는 쉰다");

    const stats = await getJson(`${base}/live-stats`);
    assert.equal(stats.status, 200);
    assert.ok(Array.isArray(stats.body.members), "/live-stats 는 멤버 목록을 준다");

    const highlights = await getJson(`${base}/highlights`);
    assert.equal(highlights.status, 200);
  } finally {
    await bot.stop();
  }

  // stop() 뒤에는 포트가 닫혀 있어야 한다(프로세스는 그대로).
  const closed = await fetch(`${base}/health`).then(
    () => false,
    () => true
  );
  assert.equal(closed, true, "stop() 이 상태 서버를 닫는다");
  assert.ok(
    logs.some((line) => line.includes("[http] 상태 서버")),
    "상태 서버를 열었다는 로그를 남긴다"
  );
});

test("startClipBot — 디스코드 토큰이 없어도 수집·HTTP 는 뜬다", async () => {
  const port = 25600 + Math.floor(Math.random() * 400);
  const base = `http://127.0.0.1:${port}`;
  const bot = startClipBot({
    env: { SERVER_PORT: String(port), DATA_DIR: tmpDir(), POLL_MS: "600000" },
    log: () => {},
    fetchImpl: fakeFetch,
  });
  try {
    // PORT 가 없으면 호스팅이 주는 SERVER_PORT 를 쓴다.
    assert.equal(bot.config.port, port);
    const health = await getJson(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
  } finally {
    await bot.stop();
  }
});

test("startClipBot — stop() 은 두 번 불러도 조용하다", async () => {
  const bot = startClipBot({
    env: { PORT: "0", DATA_DIR: tmpDir(), POLL_MS: "600000" },
    log: () => {},
    fetchImpl: fakeFetch,
  });
  await bot.stop();
  await bot.stop();
});
