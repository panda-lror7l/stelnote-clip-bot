import assert from "node:assert/strict";
import test from "node:test";
import events from "../../../src/data/pov-events.js";
import { MEMBERS } from "../../../src/members.js";
import { computeShift } from "../../../src/pov/calc.js";
import { isFixtureEvent } from "../../../src/pov/data.js";

function checkEvents(rows) {
  const ids = new Set();
  const videos = new Set();
  const people = new Set(MEMBERS.map((m) => m.id));
  for (const event of rows) {
    assert.ok(!isFixtureEvent(event) && event.eventId?.trim() && !ids.has(event.eventId));
    ids.add(event.eventId);
    assert.ok(event.title.trim() && Date.parse(event.start) < Date.parse(event.end));
    assert.match(event.start, /(Z|[+-]\d\d:\d\d)$/);
    assert.match(event.end, /(Z|[+-]\d\d:\d\d)$/);
    assert.ok(event.views.length >= 2 && event.views.length <= 9);
    assert.equal(new Set(event.views.map((v) => v.member)).size, event.views.length);
    for (const view of event.views) {
      assert.ok(people.has(view.member));
      const parts = view.segments?.length ? view.segments : [view];
      const labels = new Set();
      for (const part of parts) {
        if (part !== view) {
          assert.ok(Number.isSafeInteger(part.part) && part.part > 0 && !labels.has(part.part));
          labels.add(part.part);
        }
        assert.equal(typeof part.videoId, "string");
        assert.match(part.videoId, /^\d{1,20}$/);
        assert.ok(!videos.has(part.videoId));
        videos.add(part.videoId);
        assert.ok(Number.isSafeInteger(part.duration) && Number.isSafeInteger(part.anchor));
        assert.ok(0 <= part.anchor && part.anchor < part.duration);
        assert.equal(typeof part.published, "boolean");
        assert.ok(["estimated", "verified", "pending"].includes(part.status));
      }
    }
    for (const scene of event.scenes) {
      assert.ok(scene.title.trim() && Number.isSafeInteger(scene.delta) && scene.delta >= 0);
    }
  }
  return videos.size;
}

test("운영 합방 190건과 영상 562개의 형식·중복·범위", () => {
  assert.equal(events.length, 190);
  assert.equal(checkEvents(events), 562);
});

test("원본의 모든 방향에서 기준점·상태·링크가 일치한다", () => {
  for (const event of events) {
    for (const a of event.views) {
      for (const b of event.views) {
        if (a === b) continue;
        const r = computeShift({ event, sourceMember: a.member, sourceSec: a.anchor, targetMember: b.member });
        assert.equal(r.targetSec, b.anchor);
        assert.equal(r.status, b.status);
        const open = b.published && !b.deleted && ["estimated", "verified"].includes(b.status);
        assert.equal(r.link, open ? `https://chzzk.naver.com/video/${b.videoId}?currentTime=${b.anchor}` : null);
      }
    }
  }
});

test("중복 ID와 정수 초 범위 위반은 거부한다", () => {
  assert.throws(() => checkEvents([events[0], events[0]]));
  for (const bad of [-1, 1.5, true, events[0].views[0].duration]) {
    const row = structuredClone(events[0]);
    row.views[0].anchor = bad;
    assert.throws(() => checkEvents([row]));
  }
});

function sample(patch, sec) {
  const event = structuredClone(events[0]);
  const [a, b] = event.views;
  Object.assign(a, { anchor: 10, duration: 100 });
  Object.assign(b, { anchor: 5, duration: 30 }, patch);
  return computeShift({ event, sourceMember: a.member, sourceSec: sec, targetMember: b.member });
}

test("승격 뒤 0초와 마지막 1초만 포함하고 종료 시각은 제외한다", () => {
  assert.equal(sample({ status: "verified" }, 5).targetSec, 0);
  assert.equal(sample({ status: "verified" }, 34).targetSec, 29);
  for (const sec of [4, 35, 100, 1.5]) assert.equal(sample({}, sec).link, null);
});

test("예상·보정 완료 라벨과 링크를 구분한다", () => {
  for (const [status, label] of [["estimated", "예상 시점"], ["verified", "보정 완료"]]) {
    const r = sample({ status }, 20);
    assert.equal(r.statusLabel, label);
    assert.match(r.link, /\?currentTime=15$/);
  }
});

test("대기·삭제·비공개 대상에는 링크가 없다", () => {
  for (const patch of [{ status: "pending" }, { deleted: true }, { published: false }]) {
    assert.equal(sample(patch, 20).link, null);
  }
});
