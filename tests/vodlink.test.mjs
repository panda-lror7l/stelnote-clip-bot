import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore, MAX_REALTIME_MESSAGES } from "../src/store.js";
import {
  addLinkButton,
  isGoneError,
  linkButton,
  linkFinished,
  linkSessionMessages,
  packLinkRows,
  patchMessageLink,
  sessionButtonRow,
  VOD_BEST_LABEL,
  VOD_BUTTON_LABEL,
} from "../src/vodlink.js";
import { buildSessionPayload, notifyRealtime, notifySession } from "../src/notify.js";
import { highlightButtonRows, pickHighlights } from "../src/commands.js";

const tabi = { id: "tabi", name: "아라하시 타비", color: "#a9e5ff", channelId: "a6c4ddb09cdb160478996007bff35296" };
const OPEN_AT = Date.parse("2026-12-14T21:00:00+09:00");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-vodlink-"));
}

function sessionOf(over = {}) {
  return {
    id: "tabi:L1",
    memberId: "tabi",
    memberName: "아라하시 타비",
    title: "테스트 방송",
    openAt: OPEN_AT,
    endAt: OPEN_AT + 2 * 60 * 60 * 1000,
    ended: true,
    chat: 1200,
    videoNo: 16540256,
    peaks: [
      { offsetSec: 600, reason: "채팅 2.1배", count: 21, ratio: 2.1, perMin: 126 },
      { offsetSec: 2530, reason: "채팅 3.4배", count: 34, ratio: 3.4, perMin: 204 },
    ],
    ...over,
  };
}

/** 메시지 하나를 들고 있는 가짜 채널 — fetch/edit 만 흉내 낸다. */
function fakeChannel(id, messages = new Map()) {
  let seq = messages.size;
  return {
    id,
    sent: [],
    messages: {
      fetch: async (messageId) => {
        const found = messages.get(String(messageId));
        if (!found) throw Object.assign(new Error("Unknown Message"), { code: 10008, status: 404 });
        return found;
      },
    },
    async send(payload) {
      seq += 1;
      const message = {
        id: `${id}${String(seq).padStart(3, "0")}`,
        payload,
        components: [],
        edits: [],
        async edit(patch) {
          this.edits.push(patch);
          this.components = patch.components;
          return this;
        },
      };
      messages.set(message.id, message);
      this.sent.push(message);
      return message;
    },
    store: messages,
  };
}

function fakeClient(channels) {
  return { channels: { cache: new Map(channels.map((channel) => [channel.id, channel])) } };
}

test("링크 버튼 — style 5, 이름 80자, 잘못된 주소는 버린다", () => {
  const button = linkButton("https://chzzk.naver.com/video/1?currentTime=60", VOD_BUTTON_LABEL);
  assert.equal(button.type, 2);
  assert.equal(button.style, 5);
  assert.equal(button.label, VOD_BUTTON_LABEL);
  assert.equal(button.url, "https://chzzk.naver.com/video/1?currentTime=60");
  assert.equal(linkButton("", "x"), null);
  assert.equal(linkButton("javascript:alert(1)", "x"), null);
  assert.equal(linkButton("https://chzzk.naver.com/video/1", "가".repeat(200)).label.length <= 80, true);
  assert.equal(linkButton("https://chzzk.naver.com/video/1", "").label, "다시보기");
});

test("컴포넌트 합치기 — 기존 버튼은 두고 옆에 붙인다", () => {
  // 빈 메시지에는 줄 하나를 새로 만든다.
  const empty = addLinkButton([], { url: "https://chzzk.naver.com/video/1?currentTime=60", label: VOD_BUTTON_LABEL });
  assert.equal(empty.added, true);
  assert.equal(empty.components.length, 1);
  assert.equal(empty.components[0].components[0].url, "https://chzzk.naver.com/video/1?currentTime=60");

  // [📋 타임라인 복사] 옆에 붙는다(같은 줄, 두 번째).
  const copy = { type: 1, components: [{ type: 2, style: 2, custom_id: "clip_timeline:tabi:L1", label: "📋 타임라인 복사" }] };
  const merged = addLinkButton([copy], { url: "https://chzzk.naver.com/video/1?currentTime=60", label: VOD_BEST_LABEL });
  assert.equal(merged.added, true);
  assert.equal(merged.components.length, 1, "줄을 새로 만들지 않는다");
  assert.equal(merged.components[0].components.length, 2);
  assert.equal(merged.components[0].components[0].custom_id, "clip_timeline:tabi:L1");
  assert.equal(merged.components[0].components[1].label, VOD_BEST_LABEL);

  // 같은 주소가 이미 있으면 건드리지 않는다.
  const again = addLinkButton(merged.components, { url: "https://chzzk.naver.com/video/1?currentTime=60" });
  assert.equal(again.added, false);
  assert.equal(again.components[0].components.length, 2);

  // 버튼이 5개로 찬 줄은 건너뛰고 새 줄로.
  const full = { type: 1, components: Array.from({ length: 5 }, (_, i) => ({ type: 2, style: 5, label: `b${i}`, url: `https://example.com/${i}` })) };
  const nextRow = addLinkButton([full], { url: "https://chzzk.naver.com/video/2?currentTime=1" });
  assert.equal(nextRow.components.length, 2);
  assert.equal(nextRow.components[1].components.length, 1);

  // 줄 5개가 다 차면 더 넣지 않는다.
  const fullRow = { type: 1, components: Array.from({ length: 5 }, (_, i) => ({ type: 2, style: 5, label: `b${i}`, url: `https://example.com/f${i}` })) };
  const blocked = addLinkButton(Array.from({ length: 5 }, () => fullRow), { url: "https://chzzk.naver.com/video/9?currentTime=1" });
  assert.equal(blocked.added, false);

  // 마지막 줄에 자리가 있으면 줄을 더 만들지 않고 거기에 붙인다.
  const oneEach = { type: 1, components: [{ type: 2, style: 3, custom_id: "only", label: "only" }] };
  const fitsLast = addLinkButton(Array.from({ length: 5 }, () => oneEach), { url: "https://chzzk.naver.com/video/8?currentTime=1" });
  assert.equal(fitsLast.added, true);
  assert.equal(fitsLast.components.length, 5);
  assert.equal(fitsLast.components[4].components.length, 2);

  // 고른 메뉴(select)가 있는 줄에는 붙이지 않는다.
  const selectRow = { type: 1, components: [{ type: 3, custom_id: "pick", options: [] }] };
  const afterSelect = addLinkButton([selectRow], { url: "https://chzzk.naver.com/video/3?currentTime=1" });
  assert.equal(afterSelect.components.length, 2);
});

test("버튼 묶음 — 줄당 5개, 최대 5줄까지만", () => {
  const items = Array.from({ length: 7 }, (_, i) => ({ url: `https://chzzk.naver.com/video/${i}?currentTime=${i}`, label: `🎬 ${i}` }));
  const rows = packLinkRows(items);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].components.length, 5);
  assert.equal(rows[1].components.length, 2);

  const many = Array.from({ length: 40 }, (_, i) => ({ url: `https://chzzk.naver.com/video/${i}?currentTime=0`, label: `🎬 ${i}` }));
  const capped = packLinkRows(many);
  assert.equal(capped.length, 5);
  assert.equal(capped.flatMap((row) => row.components).length, 25);

  assert.deepEqual(packLinkRows([{ url: "", label: "x" }, { url: "https://a.b/c", label: "ok" }]).length, 1);
  assert.deepEqual(packLinkRows([]), []);
  assert.deepEqual(packLinkRows(null), []);
});

test("메시지 PATCH — 성공·이미 있음·지워짐·권한 없음", async () => {
  assert.equal(isGoneError({ code: 10008 }), true);
  assert.equal(isGoneError({ status: 403 }), true);
  assert.equal(isGoneError({ status: 404 }), true);
  assert.equal(isGoneError(new Error("Missing Access")), true);
  assert.equal(isGoneError(new Error("Network hiccup")), false);

  const messages = new Map();
  const channel = fakeChannel("111", messages);
  const sent = await channel.send({ content: "방송 중" });

  const patched = await patchMessageLink({
    channel,
    messageId: sent.id,
    url: "https://chzzk.naver.com/video/16540256?currentTime=2530",
    label: VOD_BUTTON_LABEL,
  });
  assert.equal(patched, "patched");
  const edited = messages.get(sent.id);
  assert.equal(edited.edits.length, 1);
  assert.equal(edited.components[0].components[0].style, 5);
  assert.equal(edited.components[0].components[0].url, "https://chzzk.naver.com/video/16540256?currentTime=2530");

  // 두 번 불러도 같은 주소를 또 달지 않는다.
  const twice = await patchMessageLink({
    channel,
    messageId: sent.id,
    url: "https://chzzk.naver.com/video/16540256?currentTime=2530",
    label: VOD_BUTTON_LABEL,
  });
  assert.equal(twice, "already");
  assert.equal(edited.edits.length, 1);

  // 지워진 메시지는 조용히 넘어간다.
  const gone = await patchMessageLink({ channel, messageId: "999", url: "https://chzzk.naver.com/video/1?currentTime=1" });
  assert.equal(gone, "gone");

  // 403 은 실패로 시끄럽게 남기지 않는다.
  const denied = {
    id: "222",
    messages: {
      fetch: async () => ({
        id: "222",
        components: [],
        edit: async () => {
          throw Object.assign(new Error("Missing Permissions"), { code: 50013, status: 403 });
        },
      }),
    },
  };
  const lines = [];
  const deniedResult = await patchMessageLink({
    channel: denied,
    messageId: "222",
    url: "https://chzzk.naver.com/video/1?currentTime=1",
    log: (line) => lines.push(line),
  });
  assert.equal(deniedResult, "gone");
  assert.deepEqual(lines, []);

  assert.equal(await patchMessageLink({ channel: null, messageId: "1", url: "https://a.b/c" }), "missing");
});

test("저장소 — 실시간 알림 자리와 방종 요약 자리를 적어 둔다", () => {
  const store = createStore({ dir: tmpDir(), now: () => OPEN_AT + 2 * 3600 * 1000 });
  const session = store.startSession({ member: tabi, live: { liveId: "L1", openAt: OPEN_AT, title: "방송" }, at: OPEN_AT });
  assert.deepEqual(session.realtimeMessages, []);
  assert.deepEqual(session.summaryMessages, {});

  store.addRealtimeMessage(session.id, { channelId: "111", messageId: "9001", guildId: "1", offsetSec: 640 });
  store.addRealtimeMessage(session.id, { channelId: "111", messageId: "9001", offsetSec: 700 }); // 같은 메시지는 한 번만
  store.addRealtimeMessage(session.id, { channelId: "111", messageId: "9002", offsetSec: 1200 });
  store.addRealtimeMessage(session.id, { channelId: "", messageId: "9003" }); // 채널 없으면 버린다
  const rows = store.getSession(session.id).realtimeMessages;
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.messageId), ["9001", "9002"]);
  assert.equal(rows[0].offsetSec, 640);

  store.setSummaryMessage(session.id, "1", { channelId: "111", messageId: "9100", offsetSec: 2530 });
  assert.equal(store.getSession(session.id).summaryMessages["1"].messageId, "9100");

  // 다시보기를 붙이면 버튼 달 대상이 된다.
  store.endSession(session.id, OPEN_AT + 3600 * 1000);
  assert.equal(store.vodLinkPending().length, 0, "다시보기 전에는 대상이 아니다");
  store.setVideo(session.id, 16540256);
  assert.equal(store.vodLinkPending().length, 1);
  store.markVodLinked(session.id);
  assert.equal(store.vodLinkPending().length, 0);

  // 너무 오래된 세션은 돌아보지 않는다.
  const old = store.startSession({ member: tabi, live: { liveId: "L2", openAt: OPEN_AT - 90 * 3600 * 1000 }, at: OPEN_AT - 90 * 3600 * 1000 });
  store.addRealtimeMessage(old.id, { channelId: "111", messageId: "9200", offsetSec: 100 });
  store.endSession(old.id, OPEN_AT - 90 * 3600 * 1000 + 3600 * 1000);
  store.setVideo(old.id, 16540000);
  assert.equal(store.vodLinkPending().length, 0, "72시간이 지난 세션은 넘어간다");
});

test("저장소 — 실시간 알림 자리는 최근 20개만 남긴다", () => {
  const store = createStore({ dir: tmpDir() });
  const session = store.startSession({ member: tabi, live: { liveId: "L1", openAt: OPEN_AT }, at: OPEN_AT });
  for (let i = 0; i < MAX_REALTIME_MESSAGES + 5; i += 1) {
    store.addRealtimeMessage(session.id, { channelId: "111", messageId: String(10000 + i), offsetSec: i * 300 });
  }
  const rows = store.getSession(session.id).realtimeMessages;
  assert.equal(rows.length, MAX_REALTIME_MESSAGES);
  assert.equal(rows[0].messageId, "10005", "오래된 것부터 버린다");
  assert.equal(rows[rows.length - 1].messageId, String(10000 + MAX_REALTIME_MESSAGES + 4));
});

test("방종 요약 — 다시보기가 있으면 [🎬 최고 화력 시점] 을 타임라인 버튼 옆에", () => {
  const withVideo = sessionButtonRow(sessionOf());
  assert.equal(withVideo.components.length, 2);
  assert.equal(withVideo.components[0].custom_id, "clip_timeline:tabi:L1");
  assert.equal(withVideo.components[1].label, VOD_BEST_LABEL);
  assert.equal(withVideo.components[1].url, "https://chzzk.naver.com/video/16540256?currentTime=2530", "가장 센 피크로");

  // 다시보기가 아직 없으면 타임라인 복사 버튼만.
  const noVideo = sessionButtonRow({ ...sessionOf(), videoNo: 0 });
  assert.equal(noVideo.components.length, 1);
  assert.equal(noVideo.components[0].custom_id, "clip_timeline:tabi:L1");

  const payload = buildSessionPayload(tabi, sessionOf());
  assert.equal(payload.components[0].components.length, 2);
  const latePayload = buildSessionPayload(tabi, { ...sessionOf(), videoNo: 0 });
  assert.equal(latePayload.components[0].components.length, 1);
});

test("실시간 알림을 보내면 그 메시지 자리를 세션에 적는다", async () => {
  const store = createStore({ dir: tmpDir() });
  store.setGuild("1", { channelId: "111", members: "all", mode: "realtime" });
  const session = store.startSession({ member: tabi, live: { liveId: "L1", openAt: OPEN_AT, title: "방송" }, at: OPEN_AT });
  const channel = fakeChannel("111");
  const client = fakeClient([channel]);

  const sent = await notifyRealtime({
    client,
    store,
    event: {
      member: tabi,
      session,
      summary: { chatPerMin: 84, baselinePerMin: 20, ratio: 4.2, laughShare: 0.6, windows: 6, trigger: "spike" },
      at: OPEN_AT + 640 * 1000,
      sensitivity: "normal",
    },
  });
  assert.equal(sent, 1);
  assert.equal(channel.sent.length, 1);
  const recorded = store.getSession(session.id).realtimeMessages;
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].messageId, channel.sent[0].id);
  assert.equal(recorded[0].channelId, "111");
  assert.equal(recorded[0].offsetSec, 640);
});

test("방종 요약을 보내면 그 메시지 자리를 적는다", async () => {
  const store = createStore({ dir: tmpDir() });
  store.setGuild("1", { channelId: "111", members: "all", mode: "instant" });
  const session = store.startSession({ member: tabi, live: { liveId: "L1", openAt: OPEN_AT, title: "방송" }, at: OPEN_AT });
  store.endSession(session.id, OPEN_AT + 7200 * 1000);
  store.addPeak(session.id, { at: OPEN_AT + 2530 * 1000, count: 34, ratio: 3.4, perMin: 204, score: 34, reason: "채팅 3.4배" });
  const withVideo = store.setVideo(session.id, 16540256);
  const channel = fakeChannel("111");

  const sent = await notifySession({ client: fakeClient([channel]), store, session: withVideo });
  assert.equal(sent, 1);
  const summary = store.getSession(session.id).summaryMessages["1"];
  assert.equal(summary.messageId, channel.sent[0].id);
  assert.equal(summary.offsetSec, 2530);
});

test("다시보기가 붙으면 알림 메시지들에 시점 버튼을 단다", async () => {
  const store = createStore({ dir: tmpDir() });
  const session = store.startSession({ member: tabi, live: { liveId: "L1", openAt: OPEN_AT, title: "방송" }, at: OPEN_AT });
  store.addPeak(session.id, { at: OPEN_AT + 2530 * 1000, count: 34, ratio: 3.4, perMin: 204, score: 34, reason: "채팅 3.4배" });
  const channel = fakeChannel("111");
  const client = fakeClient([channel]);

  // 생방 중 실시간 알림 두 개 + 방종 요약 하나(모두 다시보기 없이 나간 상태).
  const first = await channel.send({ content: "1" });
  const second = await channel.send({ content: "2" });
  const summary = await channel.send({ content: "3" });
  store.addRealtimeMessage(session.id, { channelId: "111", messageId: first.id, offsetSec: 640 });
  store.addRealtimeMessage(session.id, { channelId: "111", messageId: second.id, offsetSec: 1320 });
  store.setSummaryMessage(session.id, "1", { channelId: "111", messageId: summary.id, offsetSec: 2530 });

  const pending = store.setVideo(session.id, 16540256);
  const result = await linkSessionMessages({ client, session: pending });
  assert.deepEqual(
    { patched: result.patched, failed: result.failed, missing: result.missing, gone: result.gone, total: result.total },
    { patched: 3, failed: 0, missing: 0, gone: 0, total: 3 }
  );
  assert.equal(linkFinished(result), true);

  const firstEdit = store.getSession(session.id) && channel.store.get(first.id).components[0].components[0];
  assert.equal(firstEdit.label, VOD_BUTTON_LABEL);
  assert.equal(channel.store.get(first.id).components[0].components[0].url, "https://chzzk.naver.com/video/16540256?currentTime=640");
  assert.equal(channel.store.get(second.id).components[0].components[0].url, "https://chzzk.naver.com/video/16540256?currentTime=1320");
  assert.equal(channel.store.get(summary.id).components[0].components[0].label, VOD_BEST_LABEL);
  assert.equal(channel.store.get(summary.id).components[0].components[0].url, "https://chzzk.naver.com/video/16540256?currentTime=2530");

  // 두 번 돌려도 같은 버튼을 또 달지 않는다.
  const again = await linkSessionMessages({ client, session: pending });
  assert.equal(again.patched, 0);
  assert.equal(again.already, 3);
});

test("시점 버튼 — 메시지가 사라졌거나 다시보기가 없으면 실패로 세지 않는다", async () => {
  const store = createStore({ dir: tmpDir() });
  const session = store.startSession({ member: tabi, live: { liveId: "L1", openAt: OPEN_AT }, at: OPEN_AT });
  const channel = fakeChannel("111");
  const client = fakeClient([channel]);
  store.addRealtimeMessage(session.id, { channelId: "111", messageId: "777000", offsetSec: 100 });
  store.addRealtimeMessage(session.id, { channelId: "555", messageId: "777001", offsetSec: 200 });

  const pending = store.setVideo(session.id, 16540256);
  const result = await linkSessionMessages({ client, session: pending });
  assert.equal(result.gone, 1, "지워진 메시지");
  assert.equal(result.missing, 1, "없는 채널");
  assert.equal(result.failed, 0);
  assert.equal(linkFinished(result), false, "다시 시도할 여지를 남긴다");

  assert.equal((await linkSessionMessages({ client, session: { ...pending, videoNo: 0 } })).total, 0);
});

test("/하이라이트 보기 — 방송마다 대표 시점 링크 버튼, 줄당 5개", () => {
  const sessions = Array.from({ length: 7 }, (_, i) => ({
    ...sessionOf({ videoNo: 16540000 + i, openAt: OPEN_AT + i }),
    peaks: [{ offsetSec: 600 + i, ratio: 3, perMin: 180, reason: "채팅 3배" }],
  }));
  const picked = pickHighlights(sessions, { limit: 7 });
  assert.equal(picked.length, 7);
  const rows = highlightButtonRows(picked);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].components.length, 5);
  const first = rows[0].components[0];
  assert.equal(first.style, 5);
  assert.match(first.label, /^🎬 아라하시 타비 00:10:00$/);
  assert.match(first.url, /^https:\/\/chzzk\.naver\.com\/video\/16540000\?currentTime=600$/);

  // 다시보기가 없는 방송은 목록에서 빠진다(버튼도 없다).
  assert.deepEqual(highlightButtonRows(pickHighlights([{ ...sessionOf(), videoNo: 0 }])), []);
  assert.deepEqual(highlightButtonRows([]), []);
});
