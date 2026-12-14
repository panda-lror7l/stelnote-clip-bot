// 지금 방송 중인 멤버의 채팅 화력을 한 장으로 — 10초 칸 숫자만으로 계산하는 순수 함수.
//
//   분당 채팅 = 최근 60초 칸의 합을 60초 기준으로 환산(방금 붙었으면 그만큼만 나눈다)
//   평소 대비 = 그 앞 12칸(2분) 가운데값을 분당으로 환산한 값과 비교
//   ㅋㅋ 비율 = 최근 60초 채팅 중 ㅋ·ㅎ·ㅠ 등이 들어간 비율
//   ? 비율 = 최근 60초 채팅 중 물음표가 들어간 비율(ㅋㅋ만 보던 것을 넓히려고 함께 센다)
//   화력 지수 = 평소 대비·분당 채팅·ㅋㅋ 비율·후원을 0~100 으로 눌러 담은 값
//
// 화력 지수는 평소 대비 3배(45점)·분당 150건(35점)·ㅋㅋ 50%(12점)·후원 3건(8점)이면 100 이 된다.

export const SAMPLE_SEC = 60;
export const BASELINE_WINDOWS = 12;
export const MAX_WINDOWS = 30;

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function toCount(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function median(values) {
  const list = (Array.isArray(values) ? values : []).filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!list.length) return 0;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

/** 화력 지수 0~100. 평소 대비를 모르면(방송 시작 1분 안) 채팅량만으로 센다. */
export function fireIndexOf({ ratio, chatPerMin, laughShare, donations } = {}) {
  const ratioScore = ratio == null ? 0 : clamp01((Number(ratio) - 1) / 2);
  const volumeScore = clamp01(Number(chatPerMin) / 150);
  const laughScore = clamp01((Number(laughShare) - 0.15) / 0.35);
  const donationScore = clamp01(Number(donations) / 3);
  return Math.round((ratioScore * 0.45 + volumeScore * 0.35 + laughScore * 0.12 + donationScore * 0.08) * 100);
}

/**
 * 10초 칸 목록 -> 분당 채팅·평소 대비·ㅋㅋ 비율·후원.
 * @param {Array<{at:number,count:number,laugh?:number,question?:number,donations?:number}>} windows
 */
export function windowSummary(windows, { now = Date.now(), windowSec = 10, sampleSec = SAMPLE_SEC, baselineWindows = BASELINE_WINDOWS } = {}) {
  const step = Math.max(1, Number(windowSec) || 10);
  const span = Math.max(step, Number(sampleSec) || SAMPLE_SEC);
  const list = (Array.isArray(windows) ? windows : []).filter((w) => w && Number.isFinite(Number(w.at)));

  const from = Number(now) - span * 1000;
  const recent = list.filter((w) => Number(w.at) > from).slice(-Math.ceil(span / step));
  const prior = list.filter((w) => !recent.includes(w)).slice(-Math.max(1, Number(baselineWindows) || BASELINE_WINDOWS));

  const covered = Math.min(span, recent.length * step);
  const count = recent.reduce((sum, w) => sum + toCount(w.count), 0);
  const laugh = recent.reduce((sum, w) => sum + toCount(w.laugh), 0);
  const question = recent.reduce((sum, w) => sum + toCount(w.question), 0);
  const donations = recent.reduce((sum, w) => sum + toCount(w.donations), 0);
  const donationAmount = recent.reduce((sum, w) => sum + (Number(w.donationAmount) || 0), 0);

  const chatPerMin = covered ? Math.round((count * 60) / covered) : 0;
  const baselinePerMin = prior.length ? Math.round((median(prior.map((w) => toCount(w.count))) * 60) / step) : 0;
  const ratio = baselinePerMin > 0 ? Math.round((chatPerMin / baselinePerMin) * 10) / 10 : null;

  return {
    chatPerMin,
    baselinePerMin,
    ratio,
    laughShare: count ? Math.round((laugh / count) * 100) / 100 : 0,
    questionShare: count ? Math.round((question / count) * 100) / 100 : 0,
    donations,
    donationAmount,
    sampleSec: covered,
    windows: recent.length,
  };
}

/** 방송 중인 멤버 한 명 -> /live-stats 한 줄. */
export function liveRow({ member, live, session, peaks = 0, windows = [], now = Date.now(), windowSec = 10, sampleSec = SAMPLE_SEC } = {}) {
  if (!member) return null;
  const summary = windowSummary(windows, { now, windowSec, sampleSec });
  const openAt = Number(session && session.openAt) || 0;
  return {
    member: member.id,
    name: member.name,
    color: member.color || "",
    title: String((session && session.title) || (live && live.title) || "").trim(),
    category: String((live && live.category) || "").trim(),
    viewers: Number((live && live.viewers) || 0) || 0,
    startedAt: openAt ? new Date(openAt).toISOString() : null,
    durationMin: openAt ? Math.max(0, Math.round((Number(now) - openAt) / 60000)) : 0,
    peaks: toCount(peaks),
    ...summary,
    fireIndex: fireIndexOf(summary),
    url: `https://chzzk.naver.com/live/${member.channelId}`,
  };
}

/** 줄들을 화력 지수 높은 순으로 정리한 /live-stats 응답. */
export function buildLiveStats({ rows = [], monitored = 0, now = Date.now(), windowSec = 10 } = {}) {
  const members = (Array.isArray(rows) ? rows : [])
    .filter(Boolean)
    .sort((a, b) => b.fireIndex - a.fireIndex || b.chatPerMin - a.chatPerMin || a.name.localeCompare(b.name));
  return {
    ok: true,
    updatedAt: new Date(Number(now) || Date.now()).toISOString(),
    monitored: toCount(monitored),
    liveCount: members.length,
    windowSec: Math.max(1, Number(windowSec) || 10),
    sampleSec: SAMPLE_SEC,
    members,
  };
}
