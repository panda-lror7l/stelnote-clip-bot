// 서버 변동 기록 — 알림 설정·해제, 봇 초대(참여), 추방/이탈.
//
// data/events.json (store.addEvent) 에 최근 100건을 남기고,
// GET /events 로 개인 봇(tabi-my-bot) `/서버현황` 2페이지가 읽어 갑니다.
// 공개 조회라 실행자·길드 id 는 빼고 길드 이름·종류·요약·시각만 내려보냅니다.

import { oneLine } from "./util.js";

export const EVENT_TYPES = ["notice_on", "notice_off", "join", "leave"];
export const PUBLIC_EVENT_LIMIT = 100;

/** 상호작용을 한 사람의 표시 이름 — 표시 이름 > 사용자 이름 > 태그 순. */
export function actorNameOf(user) {
  if (!user || typeof user !== "object") return "";
  return oneLine(user.globalName || user.global_name || user.username || user.tag || "", 60);
}

/** 상호작용이 일어난 서버 이름 — 길드 객체 → 길드 이름 힌트 순. */
export function guildNameOf(interaction, fallback = "") {
  const fromInteraction =
    (interaction && interaction.guild && interaction.guild.name) ||
    (interaction && interaction.guildName) ||
    "";
  return oneLine(fromInteraction || fallback || "", 80);
}

/**
 * 기록 하나를 store 에 더하고 바로 디스크에 남긴다.
 * @returns {object|null} 저장한 기록
 */
export function recordEvent(store, { type, guildId, guildName, actor, detail, at, log } = {}) {
  if (!store || typeof store.addEvent !== "function") return null;
  let row = null;
  try {
    row = store.addEvent({
      type,
      guildId: guildId ? String(guildId) : "",
      guildName: guildName ? oneLine(guildName, 80) : "",
      actor: actor ? oneLine(actor, 60) : "",
      detail: detail ? oneLine(detail, 120) : "",
      at: Number(at) || Date.now(),
    });
  } catch (error) {
    if (typeof log === "function") log(`[clip] 기록을 남기지 못했어요 — ${error && error.message ? error.message : error}`);
    return null;
  }
  if (row && typeof store.flush === "function") {
    try {
      store.flush();
    } catch {
      // 바로 못 써도 다음 flush 때 남는다.
    }
  }
  return row;
}

/** 공개 GET /events 에 내려보낼 모양 — 실행자·길드 id 는 뺀다. */
export function publicEvent(row) {
  if (!row || typeof row !== "object") return null;
  return {
    type: String(row.type || ""),
    guildName: String(row.guildName || ""),
    detail: String(row.detail || ""),
    at: Number(row.at) || 0,
  };
}

/** 최신순 공개 기록 목록. */
export function publicEvents(rows, { limit = PUBLIC_EVENT_LIMIT } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const size = Math.max(1, Math.min(PUBLIC_EVENT_LIMIT, Number(limit) || PUBLIC_EVENT_LIMIT));
  return list.map(publicEvent).filter(Boolean).slice(0, size);
}
