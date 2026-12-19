// 📋 타임라인 복사 버튼 — 방종 요약 임베드 아래 버튼을 누르면
// 유튜브 댓글·팬카페에 그대로 붙여넣을 수 있는 코드 블록을 ephemeral 로 보여 준다.
//
//   예) 00:24:15 🔥 3.4배 (레전드, 미쳤다)
//
// 다시보기 URL(videoNo)이 없어도 시점 타임라인은 그대로 보여 준다.
// custom_id: clip_timeline:{sessionId}

import { findMember } from "./members.js";
import { VIDEO_URL } from "./chzzk.js";
import { stamp, oneLine } from "./util.js";
import { cleanKeywords } from "./keywords.js";

export const TIMELINE_BUTTON_PREFIX = "clip_timeline";
export const TIMELINE_BUTTON_LABEL = "📋 타임라인 복사";
export const TIMELINE_MAX = 1800;

/** [📋 타임라인 복사] 버튼 하나(줄에 다른 버튼과 함께 넣을 때). */
export function timelineButton(sessionId) {
  const raw = String(sessionId == null ? "" : sessionId).trim();
  if (!raw) return null;
  const customId = `${TIMELINE_BUTTON_PREFIX}:${raw}`;
  if (customId.length > 100) return null; // 디스코드 custom_id 는 100자까지
  return {
    type: 2,
    style: 2,
    custom_id: customId,
    label: TIMELINE_BUTTON_LABEL,
  };
}

/** 방종 요약 임베드 아래에 붙는 [📋 타임라인 복사] 버튼 한 줄. */
export function timelineButtonRow(sessionId) {
  const button = timelineButton(sessionId);
  if (!button) return null;
  return { type: 1, components: [button] };
}

/** 버튼 custom_id -> 세션 id. 세션 id 안에 ':' 가 있으니 앞의 접두사만 떼어 낸다. */
export function parseTimelineSessionId(customId) {
  const text = String(customId == null ? "" : customId);
  const prefix = `${TIMELINE_BUTTON_PREFIX}:`;
  if (!text.startsWith(prefix)) return "";
  return text.slice(prefix.length).trim();
}

function peakLine(peak) {
  const at = stamp(Math.max(0, Number(peak && peak.offsetSec) || 0));
  const ratio = Number(peak && peak.ratio) || 0;
  const perMin = Math.max(0, Math.round(Number(peak && peak.perMin) || 0));
  const head = ratio > 0 ? `${ratio.toFixed(1)}배` : perMin > 0 ? `분당 ${perMin}건` : "채팅 폭증";
  const words = cleanKeywords(peak && peak.keywords);
  const note = words.length ? ` (${words.join(", ")})` : "";
  return `${at} 🔥 ${head}${note}`;
}

/**
 * 세션 하나 -> 복사용 타임라인 글.
 * @param {object} session
 * @param {{member?:object}} options
 */
export function buildTimelineText(session, { member = null } = {}) {
  if (!session) return "";
  const found = member || findMember(session.memberId);
  const name = (found && found.name) || session.memberName || "방송";
  const title = oneLine(session.title || "방송", 80);
  const lines = [`🎬 ${name} · ${title}`];
  const peaks = (Array.isArray(session.peaks) ? session.peaks : [])
    .slice()
    .sort((a, b) => (Number(a && a.offsetSec) || 0) - (Number(b && b.offsetSec) || 0));
  // 🎤 콘서트 무대 감지 시점 — 피크와 시간 순으로 합쳐 [멤버 등장: OOO] 태그로 보여 준다.
  const stages = Array.isArray(session.stages) ? session.stages.filter(Boolean) : [];
  const events = [
    ...peaks.map((peak) => ({ offsetSec: Math.max(0, Number(peak && peak.offsetSec) || 0), peak })),
    ...stages.map((row) => ({ offsetSec: Math.max(0, Number(row && row.offsetSec) || 0), stage: row })),
  ].sort((a, b) => a.offsetSec - b.offsetSec);
  if (events.length) {
    for (const event of events) {
      if (event.stage) {
        lines.push(`${stamp(event.offsetSec)} 🎤 [멤버 등장: ${oneLine(event.stage.memberName || "멤버", 40)}]`);
      } else {
        lines.push(peakLine(event.peak));
      }
    }
  } else {
    lines.push("하이라이트 구간을 찾지 못했어요.");
  }
  if (session.videoNo) {
    const no = String(session.videoNo).replace(/\D/g, "");
    if (no) lines.push(`${VIDEO_URL}${no}`);
  }
  return lines.join("\n").slice(0, TIMELINE_MAX);
}

/** ephemeral 응답에 들어갈 코드 블록 본문. 백틱이 본문을 깨지 않게 바꾼다. */
export function buildTimelineContent(session, options = {}) {
  const text = String(buildTimelineText(session, options)).replace(/```/g, "'''");
  return ["📋 아래 타임라인을 복사해서 붙여넣으세요.", "```", text, "```"].join("\n");
}

/** [📋 타임라인 복사] 버튼 클릭 처리 — ephemeral 로 타임라인 코드 블록을 보여 준다. */
export async function handleTimelineButton({ interaction, store, log = () => {} }) {
  const sessionId = parseTimelineSessionId(interaction && interaction.customId);
  const session =
    sessionId && store && typeof store.getSession === "function" ? store.getSession(sessionId) : null;
  if (!session) {
    log(`[clip] 타임라인 요청을 찾지 못했어요 — ${sessionId || "빈 id"}`);
    return interaction.reply({
      content: "이 방송의 기록을 찾지 못했어요. 오래된 방송이면 정리됐을 수 있어요.",
      ephemeral: true,
    });
  }
  return interaction.reply({ content: buildTimelineContent(session), ephemeral: true });
}
