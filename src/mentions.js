// 알림과 함께 ping 할 대상 — 서버별 설정.
//
//   none     없음 (기본 · 기존 서버는 이 값)
//   everyone @everyone
//   here     @here
//   owner    서버장 (<@ownerId>)
//   role     원하는 역할 (<@&roleId>)
//
// allowed_mentions 를 함께 붙여 지정한 대상만 ping 되게 한다.
// 설정이 없거나 대상 id 가 비어 있으면 멘션 없이 보낸다.

export const MENTION_TYPES = ["none", "everyone", "here", "owner", "role"];
export const MENTION_DEFAULT = "none";

export const MENTION_LABEL = {
  none: "없음",
  everyone: "@everyone",
  here: "@here",
  owner: "서버장",
  role: "원하는 역할",
};

export const MENTION_CHOICES = [
  { name: "없음", value: "none" },
  { name: "@everyone", value: "everyone" },
  { name: "@here", value: "here" },
  { name: "서버장", value: "owner" },
  { name: "원하는 역할", value: "role" },
];

/** 모르는 값은 없음으로. */
export function normalizeMentionType(value) {
  return MENTION_TYPES.includes(value) ? value : MENTION_DEFAULT;
}

/** id 를 숫자만 남긴다. 비었으면 "". */
export function cleanId(value) {
  return String(value == null ? "" : value).replace(/\D/g, "");
}

/** 멘션 없음 기본값. */
export function noMention() {
  return { type: "none", text: "", allowed: { parse: [] } };
}

/**
 * 서버 설정 -> 실제로 보낼 멘션. 대상 id 가 없으면 멘션 없음으로 돌려준다.
 * @param {{mention?:string, mentionRoleId?:string, mentionOwnerId?:string}} guild
 * @param {{ownerId?:string}} options ownerId 는 저장된 값이 없을 때만 쓰는 서버장 id
 */
export function mentionFor(guild, { ownerId = "" } = {}) {
  const type = normalizeMentionType(guild && guild.mention);
  if (type === "everyone") return { type, text: "@everyone", allowed: { parse: ["everyone"] } };
  if (type === "here") return { type, text: "@here", allowed: { parse: ["everyone"] } };
  if (type === "owner") {
    const id = cleanId((guild && guild.mentionOwnerId) || ownerId);
    if (!id) return noMention();
    return { type, text: `<@${id}>`, allowed: { parse: ["users"], users: [id] } };
  }
  if (type === "role") {
    const id = cleanId(guild && guild.mentionRoleId);
    if (!id) return noMention();
    return { type, text: `<@&${id}>`, allowed: { parse: ["roles"], roles: [id] } };
  }
  return noMention();
}

/**
 * 본문에 멘션을 붙이고 allowed_mentions 를 맞춘다. 멘션이 없으면 기존처럼 멘션을 막는다.
 * @param {object} payload 디스코드 메시지 본문({ content?, embeds?, components? })
 * @param {{text:string, allowed:object}|null} mention mentionFor() 결과
 */
export function applyMention(payload, mention) {
  const base = payload || {};
  const text = String((mention && mention.text) || "");
  if (!text) return { ...base, allowed_mentions: { parse: [] } };
  const allowed = mention && mention.allowed ? mention.allowed : { parse: [] };
  const content = base.content ? `${text} ${base.content}` : text;
  return { ...base, content, allowed_mentions: allowed };
}

/** 설정 화면에 보여 줄 멘션 문구. 예: "@everyone" · "<@&123>". */
export function describeMention(guild) {
  const type = normalizeMentionType(guild && guild.mention);
  if (type === "none") return "없음";
  if (type === "everyone") return "@everyone";
  if (type === "here") return "@here";
  if (type === "owner") {
    const id = cleanId(guild && guild.mentionOwnerId);
    return id ? `서버장 (<@${id}>)` : "서버장";
  }
  if (type === "role") {
    const id = cleanId(guild && guild.mentionRoleId);
    return id ? `<@&${id}>` : "원하는 역할 (역할 미지정)";
  }
  return "없음";
}
