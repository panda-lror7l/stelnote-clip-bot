// 생방 중 실시간 화력 판단 — 60초 숫자만 보고 "지금 터졌는지"를 정하는 순수 함수.
//
//   · 세 가지 중 하나만 맞아도 알린다(ㅋㅋ가 많은 경우만 잡던 것을 넓혔다).
//     ① 급등  : 분당 minPerMin(기본 30) 이상 && 평소의 ratio배(기본 2.2) 이상
//     ② ? 몰림: ? 비율(questionShare, 기본 25%) 이상 && 분당 questionMinPerMin(기본 24) 이상
//               && 평소의 questionRatio배(기본 1.8) 이상
//     ③ 활발  : 분당 activeMinPerMin(기본 80) 이상 && 평소의 activeRatio배(기본 1.5) 이상
//     조용하다가 갑자기 몰리는 경우를 놓치지 않도록 평소값은 최소 한 칸(=분당 60/windowSec)로 둔다.
//   · 같은 방송에서는 cooldownMs(기본 5분)에 한 번만 알린다.
//   · 방송을 켜거나 다시 붙은 직후 minWindows칸(기본 6칸 = 60초)은 재고, 그 전에는 판단하지 않는다.
//     봇을 재시작하면 평소 채팅 기준선(baseline)이 비어 있어 가짜 급등이 뜨기 쉬우므로 60초를 채운 뒤에만 판단한다.
//   · 방송 시작 후 warmupMs(기본 10분)가 지나기 전에도 알리지 않는다.
//     켜자마자 오프닝 인사·대기방 채팅이 몰려 평소의 몇 배가 되기 때문에, 그 구간은 방송의 하이라이트가 아니다.
//   · 위 기준값은 패널 환경변수(REALTIME_*)로 하나씩 바꿀 수 있다.

export const REALTIME_DEFAULTS = {
  windowSec: 10,
  ratio: 2.2,
  minPerMin: 30,
  // ? 반응이 몰렸을 때
  questionShare: 0.25,
  questionMinPerMin: 24,
  questionRatio: 1.8,
  // ?·ㅋㅋ 구분 없이 채팅창 자체가 아주 활발할 때
  activeMinPerMin: 80,
  activeRatio: 1.5,
  cooldownMs: 300000,
  // 봇 재시작·재접속 직후 평소 기준선이 빈 상태에서 가짜 급등이 뜨지 않게 6칸(60초)을 채운 뒤 판단한다.
  minWindows: 6,
  warmupMs: 10 * 60 * 1000,
};

export const REALTIME_TRIGGERS = ["spike", "question", "active"];

/** 콘솔 로그에 쓰는 짧은 이름. */
export const REALTIME_TRIGGER_LABELS = {
  spike: "급등",
  question: "? 몰림",
  active: "활발",
};

function positive(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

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
 * 어느 조건으로 알릴지 고른다. 셋 다 아니면 null.
 * 급등이 가장 세게 터진 경우라 먼저 보고, 그다음 ? 몰림, 마지막으로 활발을 본다.
 * @param {{perMin?:number, ratio?:number, questionShare?:number}} numbers
 * @param {object} config REALTIME_DEFAULTS 위에 덮어쓸 값
 * @returns {null | "spike" | "question" | "active"}
 */
export function triggerOf({ perMin = 0, ratio = 0, questionShare = 0 } = {}, config = {}) {
  const cfg = { ...REALTIME_DEFAULTS, ...(config || {}) };
  const per = Math.max(0, Number(perMin) || 0);
  const rel = Math.max(0, Number(ratio) || 0);
  const share = Math.max(0, Number(questionShare) || 0);

  if (
    per >= positive(cfg.minPerMin, REALTIME_DEFAULTS.minPerMin) &&
    rel >= positive(cfg.ratio, REALTIME_DEFAULTS.ratio)
  ) {
    return "spike";
  }
  if (
    share >= positive(cfg.questionShare, REALTIME_DEFAULTS.questionShare) &&
    per >= positive(cfg.questionMinPerMin, REALTIME_DEFAULTS.questionMinPerMin) &&
    rel >= positive(cfg.questionRatio, REALTIME_DEFAULTS.questionRatio)
  ) {
    return "question";
  }
  if (
    per >= positive(cfg.activeMinPerMin, REALTIME_DEFAULTS.activeMinPerMin) &&
    rel >= positive(cfg.activeRatio, REALTIME_DEFAULTS.activeRatio)
  ) {
    return "active";
  }
  return null;
}

/**
 * 실시간 알림을 보낼 만한가.
 * @param {object} summary windowSummary() 결과(chatPerMin·baselinePerMin·laughShare·questionShare·donations)
 * @param {{lastAt?:number, now?:number, config?:object, startedAt?:number, elapsedSec?:number}} options
 *   startedAt 은 방송 시작 시각(openAt), elapsedSec 은 방송 시작 후 지난 초.
 * @returns {null | {at:number, trigger:string, ratio:number, perMin:number, baselinePerMin:number, laughShare:number, questionShare:number, donations:number, sampleSec:number, elapsedSec:number}}
 */
export function checkRealtime(summary, { lastAt = 0, now = Date.now(), config = {}, startedAt = 0, elapsedSec = null } = {}) {
  const cfg = { ...REALTIME_DEFAULTS, ...(config || {}) };
  if (!summary) return null;
  const { perMin, baseline, ratio } = realtimeRatio(summary, { windowSec: cfg.windowSec });
  if (Math.max(0, Math.floor(Number(summary.windows) || 0)) < cfg.minWindows) return null;

  // 방송 시작 후 워밍업(기본 10분) — 켜자마자 몰리는 오프닝 채팅은 알리지 않는다.
  const elapsed = elapsedSecOf({ now, startedAt, elapsedSec });
  const warmupSec = Math.max(0, Math.ceil(Number(cfg.warmupMs) / 1000));
  if (elapsed != null && warmupSec > 0 && elapsed < warmupSec) return null;

  const questionShare = Math.max(0, Number(summary.questionShare) || 0);
  const trigger = triggerOf({ perMin, ratio, questionShare }, cfg);
  if (!trigger) return null;
  if (lastAt && Number(now) - Number(lastAt) < cfg.cooldownMs) return null;

  return {
    at: Number(now) || Date.now(),
    trigger,
    ratio: Math.round(ratio * 10) / 10,
    perMin,
    baselinePerMin: baseline,
    laughShare: Number(summary.laughShare) || 0,
    questionShare: Math.round(questionShare * 100) / 100,
    donations: Math.max(0, Math.floor(Number(summary.donations) || 0)),
    sampleSec: Math.max(0, Math.round(Number(summary.sampleSec) || 0)),
    elapsedSec: elapsed == null ? 0 : elapsed,
  };
}
