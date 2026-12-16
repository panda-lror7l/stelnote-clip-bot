// 채팅 화력 감지 — 10초 칸의 채팅 수만 보고 "평소보다 확 터졌는지"를 판단하는 순수 함수.
// 소켓·디스크와 떼어 두어 숫자만 넣어 시험할 수 있다.
//
// 판단 기준
//   · 최근 baselineWindows칸(기본 12칸 = 2분)의 가운데값을 평소로 본다.
//   · warmupWindows칸(기본 6칸 = 1분)이 쌓이기 전에는 판단하지 않는다(방송 시작 직후 오탐 방지).
//   · 지금 칸이 ① 절대 최소(minCount) 이상, ② 평소의 ratio배 이상일 때만 "터졌다"고 본다.
//   · 후원은 한 건을 donationBonus칸만큼 얹어 기준을 살짝 낮춘다.
//   · 한 번 잡으면 cooldownMs(기본 3분) 동안 다시 잡지 않는다.
//   · 방송당 topPeaks개까지만 남긴다(센 순서).
//   · 방송 시작 후 warmupMs(기본 10분)가 지나기 전에 찍힌 칸은 후보로 남기지 않는다.
//     오프닝 인사·대기방 채팅으로 터진 구간은 방송의 하이라이트가 아니라서다.
//     (그 구간도 평소값을 쌓기 위해 기록에는 넣는다.)
//   · 그 칸에 함께 들어온 keywords(최근 채팅에서 뽑은 인기 단어 최대 3개)는 피크에 그대로 싣는다.

import { cleanKeywords } from "./keywords.js";

export const FIRE_DEFAULTS = {
  windowSec: 10,
  baselineWindows: 12,
  warmupWindows: 6,
  ratio: 2.4,
  minCount: 7,
  cooldownMs: 180000,
  topPeaks: 5,
  donationBonus: 5,
  warmupMs: 10 * 60 * 1000,
};

/** 평소량이 많은 방송은 "몇 배"가 잘 안 나온다 — 기준 배수를 조금씩 낮춘다(2.4 → 2.0 → 1.8). */
export function ratioFor(baseline, ratio = FIRE_DEFAULTS.ratio) {
  const given = Number(ratio);
  const base = Number.isFinite(given) && given > 0 ? given : FIRE_DEFAULTS.ratio;
  // 크게 잡은 FIRE_RATIO 를 넣어도 바닥(1.8)보다 낮아지지는 않게 둔다.
  if (baseline >= 120) return Math.max(1.8, Math.round((base - 0.8) * 100) / 100);
  if (baseline >= 50) return Math.max(2, Math.round((base - 0.4) * 100) / 100);
  return base;
}

/** 가운데값. 빈 배열이면 0. */
export function median(values) {
  const list = (Array.isArray(values) ? values : []).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!list.length) return 0;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

export function isLaugh(text) {
  return /(ㅋ{2,}|ㅎ{2,}|lol|ㅠ{2,}|!{2,}|ㄷ{2,})/i.test(String(text || ""));
}

export function isQuestion(text) {
  return /[?？]/.test(String(text || ""));
}

/** 화면·디스코드에 그대로 나가는 한 줄. */
export function reasonOf({ ratio, perMin, laughShare, questionShare, donations, count }) {
  const parts = [];
  if (Number.isFinite(ratio) && ratio >= 1.5) parts.push(`채팅 ${ratio.toFixed(1)}배`);
  if (Number.isFinite(perMin) && perMin > 0) parts.push(`분당 ${Math.round(perMin)}`);
  if (Number.isFinite(laughShare) && laughShare >= 0.3) parts.push(`ㅋ 도배 ${Math.round(laughShare * 100)}%`);
  if (Number.isFinite(questionShare) && questionShare >= 0.25) parts.push(`? 반응 ${Math.round(questionShare * 100)}%`);
  if (Number.isFinite(donations) && donations > 0) parts.push(`후원 ${donations}`);
  if (!parts.length && count) parts.push(`채팅 ${count}건`);
  return parts.join(" · ") || "채팅 폭증";
}

/**
 * 방송 하나를 감지하는 감지기.
 * @returns {{ push: Function, peaks: Function, state: Function, reset: Function, config: object }}
 */
export function createSpikeDetector(options = {}) {
  const cfg = { ...FIRE_DEFAULTS, ...(options || {}) };
  const history = [];
  let peaks = [];
  let lastFiredAt = 0;
  let windowCount = 0;
  const warmupSec = Number.isFinite(Number(cfg.warmupMs)) ? Math.max(0, Math.ceil(Number(cfg.warmupMs) / 1000)) : 0;

  function reset() {
    history.length = 0;
    peaks = [];
    lastFiredAt = 0;
    windowCount = 0;
  }

  /**
   * 한 칸을 넣는다.
   * @param {{at?: number, count?: number, laugh?: number, question?: number, donations?: number, elapsedSec?: number}} bucket
   *   elapsedSec 은 방송 시작 후 지난 초. 주지 않으면 워밍업을 따지지 않는다.
   * @returns {null | object} 터졌으면 peak, 아니면 null
   */
  function push(bucket) {
    const at = Number(bucket && bucket.at) || Date.now();
    const count = Math.max(0, Math.floor(Number(bucket && bucket.count) || 0));
    const laugh = Math.max(0, Math.floor(Number(bucket && bucket.laugh) || 0));
    const question = Math.max(0, Math.floor(Number(bucket && bucket.question) || 0));
    const donations = Math.max(0, Math.floor(Number(bucket && bucket.donations) || 0));
    const elapsedGiven = Number(bucket && bucket.elapsedSec);
    const elapsedSec =
      bucket && bucket.elapsedSec != null && Number.isFinite(elapsedGiven) ? Math.max(0, Math.floor(elapsedGiven)) : null;

    // 조용하다가 갑자기 터지는 경우도 잡아야 하니 평소량은 최소 1로 둔다.
    const baseline = Math.max(1, median(history.slice(-cfg.baselineWindows)));
    const ready = history.length >= cfg.warmupWindows;
    const inWarmup = elapsedSec != null && warmupSec > 0 && elapsedSec < warmupSec;
    const weighted = count + donations * cfg.donationBonus;
    const ratio = baseline > 0 ? weighted / baseline : 0;
    const perMin = Math.round((count * 60) / cfg.windowSec);
    const laughShare = count > 0 ? laugh / count : 0;
    const questionShare = count > 0 ? question / count : 0;

    history.push(count);
    if (history.length > cfg.baselineWindows * 3) history.splice(0, history.length - cfg.baselineWindows * 3);
    windowCount += 1;

    if (!ready || weighted < cfg.minCount) return null;
    if (inWarmup) return null;
    if (ratio < ratioFor(baseline, cfg.ratio)) return null;
    if (lastFiredAt && at - lastFiredAt < cfg.cooldownMs) return null;

    lastFiredAt = at;
    const peak = {
      at,
      count,
      laugh,
      question,
      donations,
      baseline,
      ratio: Number(ratio.toFixed(2)),
      perMin,
      laughShare: Number(laughShare.toFixed(2)),
      questionShare: Number(questionShare.toFixed(2)),
      score: count + donations * cfg.donationBonus,
      keywords: cleanKeywords(bucket && bucket.keywords),
    };
    peak.reason = reasonOf(peak);
    peaks.push(peak);
    peaks.sort((a, b) => b.score - a.score || b.ratio - a.ratio);
    if (peaks.length > cfg.topPeaks) peaks.length = cfg.topPeaks;
    return peak;
  }

  /** 지금까지 센 것 중 센 순서대로(최대 topPeaks개). */
  function topPeaks() {
    return peaks.slice();
  }

  function state() {
    return {
      windows: windowCount,
      baseline: Math.max(0, median(history.slice(-cfg.baselineWindows))),
      peaks: peaks.length,
      lastFiredAt,
    };
  }

  return { push, peaks: topPeaks, state, reset, config: cfg };
}
