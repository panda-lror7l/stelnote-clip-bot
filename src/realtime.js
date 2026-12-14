// 생방 중 실시간 화력 판단 — 60초 숫자만 보고 "지금 터졌는지"를 정하는 순수 함수.
//
//   · 평소(그 앞 2분) 분당 채팅보다 ratio배(기본 2.8) 이상이어야 한다.
//     조용하다가 갑자기 몰리는 경우를 놓치지 않도록 평소값은 최소 한 칸(=분당 60/windowSec)로 둔다.
//   · 분당 채팅이 minPerMin(기본 30) 이상이어야 한다(한두 건으로 울리지 않게).
//   · 같은 방송에서는 cooldownMs(기본 5분)에 한 번만 알린다.
//   · 방송을 켜거나 다시 붙은 직후 minWindows칸(기본 3칸 = 30초)은 재고, 그 전에는 판단하지 않는다.
//   · 방송 시작 후 warmupMs(기본 10분)가 지나기 전에도 알리지 않는다.
//     켜자마자 오프닝 인사·대기방 채팅이 몰려 평소의 몇 배가 되기 때문에, 그 구간은 방송의 하이라이트가 아니다.

export const REALTIME_DEFAULTS = {
  windowSec: 10,
  ratio: 2.8,
  minPerMin: 30,
  cooldownMs: 300000,
  minWindows: 3,
  warmupMs: 10 * 60 * 1000,
};

/**
 * 방송 시작 후 지난 초. 모르면 null(워밍업 판단을 건너뛴다).
 * @param {{now?:number, startedAt?:number, elapsedSec?:number}} input
 */
export function elapsedSecOf({ now = Date.now(), startedAt = 0, elapsedSec = null } = {}) {
  const given = Number(elapsedSec);
  if (elapsedSec != null && Number.isFinite(given)) return Math.max(0, Math.floor(given));
  const start = Number(startedAt);
  if (Number.isFinite(start) && start > 0) return Math.max(0, Math.floor((Number(now) - start) / 1000));
  return null;
}

/** 지금 분당 채팅과 평소를 견준 값. */
export function realtimeRatio(summary, { windowSec = REALTIME_DEFAULTS.windowSec } = {}) {
  const step = Math.max(1, Number(windowSec) || REALTIME_DEFAULTS.windowSec);
  const perMin = Math.max(0, Math.round(Number(summary && summary.chatPerMin) || 0));
  const floor = Math.round(60 / step);
  const baseline = Math.max(Math.round(Number(summary && summary.baselinePerMin) || 0), floor);
  const ratio = baseline > 0 ? perMin / baseline : 0;
  return { perMin, baseline, ratio };
}

/**
 * 실시간 알림을 보낼 만한가.
 * @param {object} summary windowSummary() 결과(chatPerMin·baselinePerMin·laughShare·donations)
 * @param {{lastAt?:number, now?:number, config?:object, startedAt?:number, elapsedSec?:number}} options
 *   startedAt 은 방송 시작 시각(openAt), elapsedSec 은 방송 시작 후 지난 초.
 * @returns {null | {at:number, ratio:number, perMin:number, baselinePerMin:number, laughShare:number, donations:number, sampleSec:number, elapsedSec:number}}
 */
export function checkRealtime(summary, { lastAt = 0, now = Date.now(), config = {}, startedAt = 0, elapsedSec = null } = {}) {
  const cfg = { ...REALTIME_DEFAULTS, ...(config || {}) };
  const { perMin, baseline, ratio } = realtimeRatio(summary, { windowSec: cfg.windowSec });
  if (!summary) return null;
  if (Math.max(0, Math.floor(Number(summary.windows) || 0)) < cfg.minWindows) return null;

  // 방송 시작 후 워밍업(기본 10분) — 켜자마자 몰리는 오프닝 채팅은 알리지 않는다.
  const elapsed = elapsedSecOf({ now, startedAt, elapsedSec });
  const warmupSec = Math.max(0, Math.ceil(Number(cfg.warmupMs) / 1000));
  if (elapsed != null && warmupSec > 0 && elapsed < warmupSec) return null;

  if (perMin < cfg.minPerMin) return null;
  if (ratio < cfg.ratio) return null;
  if (lastAt && Number(now) - Number(lastAt) < cfg.cooldownMs) return null;
  return {
    at: Number(now) || Date.now(),
    ratio: Math.round(ratio * 10) / 10,
    perMin,
    baselinePerMin: baseline,
    laughShare: Number(summary.laughShare) || 0,
    donations: Math.max(0, Math.floor(Number(summary.donations) || 0)),
    sampleSec: Math.max(0, Math.round(Number(summary.sampleSec) || 0)),
    elapsedSec: elapsed == null ? 0 : elapsed,
  };
}
