import test from "node:test";
import assert from "node:assert/strict";
import { createSpikeDetector, median, ratioFor, isLaugh, isQuestion, reasonOf, FIRE_DEFAULTS } from "../src/fire.js";

test("median — 짝수는 가운데 두 값의 평균", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), 0);
  assert.equal(median([5, "x", 7]), 6);
});

test("ratioFor — 평소량이 많으면 기준 배수를 낮춘다", () => {
  assert.equal(ratioFor(10), 3);
  assert.equal(ratioFor(60), 2.6);
  assert.equal(ratioFor(200), 2.2);
});

test("isLaugh / isQuestion", () => {
  assert.equal(isLaugh("ㅋㅋㅋㅋ"), true);
  assert.equal(isLaugh("lol"), true);
  assert.equal(isLaugh("안녕"), false);
  assert.equal(isQuestion("뭐해?"), true);
  assert.equal(isQuestion("뭐해"), false);
});

test("reasonOf — 숫자를 한 줄로", () => {
  const text = reasonOf({ ratio: 3.42, perMin: 96, laughShare: 0.55, donations: 2, count: 16 });
  assert.match(text, /채팅 3\.4배/);
  assert.match(text, /분당 96/);
  assert.match(text, /ㅋ 도배 55%/);
  assert.match(text, /후원 2/);
});

test("warmup 이 쌓이기 전에는 잡지 않는다", () => {
  const detector = createSpikeDetector({ windowSec: 10 });
  for (let i = 0; i < FIRE_DEFAULTS.warmupWindows - 1; i += 1) {
    assert.equal(detector.push({ at: 1000 * i, count: 1 }), null);
  }
  // 6번째 칸부터 판단 — 조용하던 중에 터지면 잡힌다.
  assert.equal(detector.push({ at: 6000, count: 0 }), null);
  const peak = detector.push({ at: 7000, count: 12 });
  assert.ok(peak);
  assert.equal(peak.count, 12);
  assert.equal(peak.ratio, 12);
});

test("쿨타임 3분 안에는 다시 잡지 않는다", () => {
  const detector = createSpikeDetector({ windowSec: 10 });
  for (let i = 0; i < 6; i += 1) detector.push({ at: i * 10000, count: 1 });
  const first = detector.push({ at: 60000, count: 20 });
  assert.ok(first);
  const second = detector.push({ at: 90000, count: 30 });
  assert.equal(second, null);
  const third = detector.push({ at: 60000 + 180000, count: 30 });
  assert.ok(third);
});

test("상위 피크는 topPeaks 개까지만 남는다", () => {
  const detector = createSpikeDetector({ windowSec: 10, cooldownMs: 0, topPeaks: 3 });
  for (let i = 0; i < 6; i += 1) detector.push({ at: i * 10000, count: 1 });
  const counts = [12, 30, 20, 45];
  counts.forEach((count, index) => detector.push({ at: 100000 + index * 20000, count }));
  const peaks = detector.peaks();
  assert.equal(peaks.length, 3);
  assert.deepEqual(
    peaks.map((p) => p.count),
    [45, 30, 20]
  );
});

test("후원 한 건은 보너스로 얹는다", () => {
  const detector = createSpikeDetector({ windowSec: 10, minCount: 8, donationBonus: 5 });
  for (let i = 0; i < 6; i += 1) detector.push({ at: i * 10000, count: 1 });
  const peak = detector.push({ at: 70000, count: 3, donations: 1 });
  assert.ok(peak, "3건 + 후원 1건 = 8로 기준을 넘는다");
  assert.match(peak.reason, /후원 1/);
});

test("reset 은 기록을 비운다", () => {
  const detector = createSpikeDetector({ windowSec: 10 });
  for (let i = 0; i < 10; i += 1) detector.push({ at: i * 10000, count: 2 });
  detector.reset();
  assert.equal(detector.state().windows, 0);
  assert.equal(detector.peaks().length, 0);
});

test("방송 시작 10분(600초) 안쪽 칸은 클립 후보로 남기지 않는다", () => {
  const detector = createSpikeDetector({ windowSec: 10, cooldownMs: 0 });
  assert.equal(FIRE_DEFAULTS.warmupMs, 600000);

  // 1분 조용히 지나간 뒤, 방송 48초 지점에서 채팅이 몰린다.
  for (let i = 0; i < 6; i += 1) detector.push({ at: i * 10000, count: 1, elapsedSec: i * 10 });
  assert.equal(detector.push({ at: 48000, count: 54, elapsedSec: 48 }), null, "48초 폭증은 후보가 아니다");

  // 9분 59초까지도 그대로.
  assert.equal(detector.push({ at: 599000, count: 54, elapsedSec: 599 }), null, "599초 폭증도 후보가 아니다");
  assert.equal(detector.peaks().length, 0);

  // 600초부터는 잡는다.
  const peak = detector.push({ at: 600000, count: 54, elapsedSec: 600 });
  assert.ok(peak, "600초 폭증은 후보로 잡는다");
  assert.equal(detector.peaks().length, 1);
});

test("워밍업 중에도 평소값은 쌓아 둔다 — 10분 뒤 바로 판단할 수 있게", () => {
  const detector = createSpikeDetector({ windowSec: 10, cooldownMs: 0, warmupMs: 60000 });
  for (let i = 0; i < 6; i += 1) detector.push({ at: i * 10000, count: 20, elapsedSec: i * 10 });
  assert.equal(detector.state().windows, 6, "워밍업 칸도 기록에는 들어간다");
  assert.equal(detector.state().baseline, 20);
  const peak = detector.push({ at: 60000, count: 61, elapsedSec: 60 });
  assert.ok(peak);
  assert.equal(peak.ratio, 3.05);
});

test("워밍업을 끄면(0) 방송 초반에도 잡는다", () => {
  const detector = createSpikeDetector({ windowSec: 10, cooldownMs: 0, warmupMs: 0 });
  for (let i = 0; i < 6; i += 1) detector.push({ at: i * 10000, count: 1, elapsedSec: i * 10 });
  assert.ok(detector.push({ at: 48000, count: 54, elapsedSec: 48 }));
});

test("경과 시간을 주지 않으면 워밍업을 따지지 않는다(옛 호출 그대로)", () => {
  const detector = createSpikeDetector({ windowSec: 10, cooldownMs: 0 });
  for (let i = 0; i < 6; i += 1) detector.push({ at: i * 10000, count: 1 });
  assert.ok(detector.push({ at: 48000, count: 54 }));
});
