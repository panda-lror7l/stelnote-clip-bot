// 서버별 야간 방해금지 시간대 (KST).
//
//   예) 01:00 ~ 07:00 → 1시 이상 7시 미만(시(hour) 기준, KST)에는 실시간 알림을 조용히 건너뛴다.
//   23:00 ~ 07:00 처럼 자정을 넘기는 구간도 된다.
//   방종 요약(다시보기 하이라이트)과 전체 공지는 방해금지와 상관없이 정상 발송한다.
//   설정이 없거나 시작·종료가 같으면 방해금지 없음.

import { kstHour } from "./util.js";

export const QUIET_OFF = -1;

function hourOf(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 23 ? n : null;
}

/** 시작·종료 시각 -> {start,end} 또는 null(끄기). 같으면 null. */
export function normalizeQuietHours(start, end) {
  const a = hourOf(start);
  const b = hourOf(end);
  if (a == null || b == null || a === b) return null;
  return { start: a, end: b };
}

/** 서버 설정에서 방해금지 시간대를 꺼낸다. 없으면 null. */
export function quietHoursOf(guild) {
  if (!guild || typeof guild !== "object") return null;
  return normalizeQuietHours(guild.quietStart, guild.quietEnd);
}

/** 그 시각(KST 기준 시)이 방해금지 안인가. */
export function isQuietAt(guild, at = Date.now()) {
  const quiet = quietHoursOf(guild);
  if (!quiet) return false;
  const hour = kstHour(Number(at) || Date.now());
  if (quiet.start < quiet.end) return hour >= quiet.start && hour < quiet.end;
  // 자정을 넘기는 구간 — 예: 23시 ~ 7시
  return hour >= quiet.start || hour < quiet.end;
}

const pad2 = (n) => String(n).padStart(2, "0");

/** "01:00 ~ 07:00 (KST)" / 없으면 "없음". */
export function describeQuiet(guild) {
  const quiet = quietHoursOf(guild);
  if (!quiet) return "없음";
  return `${pad2(quiet.start)}:00 ~ ${pad2(quiet.end)}:00 (KST)`;
}

/** "01:00 ~ 07:00" — 문장에 넣는 짧은 표기. */
export function quietRangeText(quiet) {
  if (!quiet) return "";
  return `${pad2(quiet.start)}:00 ~ ${pad2(quiet.end)}:00`;
}
