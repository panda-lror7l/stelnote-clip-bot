// 세션의 대표 피크 고르기 — 방송 하나에서 "가장 센 시점"은 한 군데서만 정한다.
//
//   · 화력 배수(ratio) → 분당 채팅(perMin) → 점수(score) 순으로 센 것을 고른다.
//   · /하이라이트 보기 의 화력순 정렬, 방종 요약의 [🎬 최고 화력 시점] 버튼이 모두 이 값을 쓴다.
//
// commands.js 와 vodlink.js 가 서로를 부르지 않도록(순환 import 방지) 따로 둔다.

import { videoUrl } from "./chzzk.js";

/** 세션에서 가장 센 피크. 없으면 null. */
export function bestPeak(session) {
  const peaks = (session && Array.isArray(session.peaks) ? session.peaks : []).filter(Boolean);
  if (!peaks.length) return null;
  let best = peaks[0];
  for (const peak of peaks.slice(1)) {
    const r = Number(peak.ratio) || 0;
    const br = Number(best.ratio) || 0;
    if (r > br) {
      best = peak;
      continue;
    }
    if (r === br) {
      const m = Number(peak.perMin) || 0;
      const bm = Number(best.perMin) || 0;
      if (m > bm || (m === bm && (Number(peak.score) || 0) > (Number(best.score) || 0))) best = peak;
    }
  }
  return best;
}

/** 세션 + 피크 -> 그 시점의 다시보기 주소. 다시보기가 없으면 빈 문자열. */
export function jumpUrl(session, peak) {
  const videoNo = session && session.videoNo;
  if (!videoNo) return "";
  return videoUrl(videoNo, peak ? Number(peak.offsetSec) || 0 : 0);
}
