import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/store.js";
import { createHttpServer } from "../src/http.js";

const member = { id: "tabi", name: "아라하시 타비", channelId: "a6c4ddb09cdb160478996007bff35296" };

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-http-"));
}

function setup() {
  const store = createStore({ dir: tmpDir() });
  const session = store.startSession({ member, live: { liveId: "L1", title: "테스트 방송", openAt: 1_000_000 }, at: 1_000_000 });
  store.addPeak(session.id, { at: 1_000_000 + 2530 * 1000, count: 34, ratio: 3.4, perMin: 204, score: 34, reason: "채팅 3.4배" });
  store.endSession(session.id, 2_000_000);
  store.setVideo(session.id, 16540256);

  const collector = {
    status: () => ({
      running: true,
      members: new Array(15).fill(0),
      live: [{ id: "tabi", name: "아라하시 타비", title: "테스트 방송", viewers: 321 }],
      polls: 3,
      lastPollAt: 1_700_000_000_000,
      lastPollError: "",
    }),
    liveMembers: () => [{ id: "tabi", name: "아라하시 타비", title: "테스트 방송", viewers: 321 }],
    liveStats: () => ({
      ok: true,
      updatedAt: "2026-12-14T12:00:00.000Z",
      monitored: 15,
      liveCount: 1,
      windowSec: 10,
      sampleSec: 60,
      members: [
        {
          member: "tabi",
          name: "아라하시 타비",
          color: "#a9e5ff",
          title: "테스트 방송",
          category: "talk",
          viewers: 321,
          chatPerMin: 74,
          baselinePerMin: 30,
          ratio: 2.5,
          laughShare: 0.4,
          donations: 1,
          donationAmount: 0,
          peaks: 1,
          fireIndex: 62,
          sampleSec: 60,
          windows: 6,
          startedAt: "2026-12-14T11:00:00.000Z",
          durationMin: 60,
          url: "https://chzzk.naver.com/live/a6c4ddb09cdb160478996007bff35296",
        },
      ],
    }),
  };

  const ctx = {
    store,
    collector,
    config: { version: "test" },
    startedAt: Date.now() - 5000,
    log: () => {},
    discordReady: () => false,
  };
  const server = createHttpServer(ctx);
  return { server, store, session };
}

async function withServer(fn) {
  const { server, store, session } = setup();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    await fn({ base: `http://127.0.0.1:${port}`, store, session });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("GET /health — 봇 상태", async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.collector.members, 15);
    assert.equal(body.collector.live, 1);
    assert.equal(body.store.withVideo, 1);
    assert.equal(body.discord, false);
    assert.ok(body.memory.rssMb > 0);
  });
});

test("GET /highlights — 시점 링크가 담긴다", async () => {
  await withServer(async ({ base }) => {
    const body = await (await fetch(`${base}/highlights`)).json();
    assert.equal(body.count, 1);
    assert.equal(body.sessions[0].videoNo, 16540256);
    assert.equal(body.sessions[0].peaks[0].url, "https://chzzk.naver.com/video/16540256?currentTime=2530");
    assert.equal(body.sessions[0].peaks[0].at, "00:42:10");

    const filtered = await (await fetch(`${base}/highlights?member=nana`)).json();
    assert.equal(filtered.count, 0);

    const byName = await (await fetch(`${base}/highlights?member=${encodeURIComponent("아라하시 타비")}`)).json();
    assert.equal(byName.count, 1);
  });
});

test("GET /live-stats — 지금 채팅 화력", async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/live-stats`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /application\/json/);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.monitored, 15);
    assert.equal(body.liveCount, 1);
    assert.equal(body.sampleSec, 60);
    assert.equal(body.members[0].member, "tabi");
    assert.equal(body.members[0].chatPerMin, 74);
    assert.equal(body.members[0].ratio, 2.5);

    const none = await (await fetch(`${base}/live-stats?member=nana`)).json();
    assert.equal(none.liveCount, 0);
    assert.deepEqual(none.members, []);
    assert.equal(none.member, "nana");

    const byName = await (await fetch(`${base}/live-stats?member=${encodeURIComponent("아라하시 타비")}`)).json();
    assert.equal(byName.liveCount, 1);

    const unknown = await fetch(`${base}/live-stats?member=nobody`);
    assert.equal(unknown.status, 400);
    assert.equal((await unknown.json()).error, "unknown_member");
  });
});

test("GET / — 사람이 보는 화면", async () => {
  await withServer(async ({ base }) => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /text\/html/);
    const html = await res.text();
    assert.match(html, /스텔노트 클립봇/);
    assert.match(html, /아라하시 타비/);
    assert.match(html, /16540256\?currentTime=2530/);
    assert.match(html, /\/live-stats/);
  });
});

test("모르는 경로는 404, POST 는 405", async () => {
  await withServer(async ({ base }) => {
    const missing = await fetch(`${base}/nope`);
    assert.equal(missing.status, 404);
    const post = await fetch(`${base}/health`, { method: "POST" });
    assert.equal(post.status, 405);
  });
});
