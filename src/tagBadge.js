// 방송 제목의 주제 배지 — classifyClip 결과를 알림·목록에 짧게 붙입니다.
// '기타'는 단서가 없을 때라 아무것도 붙이지 않습니다.
import { classifyClip } from "./classifyClip.js";

export const CLIP_TAG_BADGES = Object.freeze({
  노래: "🎵 노래",
  게임: "🎮 게임",
  토크: "💬 토크",
  합방: "🤝 합방",
  "사고/레전드": "💥 사고/레전드",
  "방종/인사": "👋 방종/인사",
  "더빙/상황극": "🎭 더빙/상황극",
  "이벤트/기념일": "🎉 이벤트/기념일",
});

/** 제목의 주 태그. 문자열이 아니면 '기타'. */
export function clipTagOf(title) {
  if (typeof title !== "string" || !title.trim()) return "기타";
  return classifyClip(title).primaryTag;
}

/** 알림에 붙일 주제 배지. '기타'면 빈 문자열. */
export function clipTagBadge(title) {
  return CLIP_TAG_BADGES[clipTagOf(title)] || "";
}
