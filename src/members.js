// 스텔라이브 15명 — 치지직 채널 ID 와 상징색.
// 공개된 채널 정보만 담는다(비밀키·내부 경로 없음).
// 콘서트 당일(2026-12-20) 감시하는 공식 채널은 OFFICIAL_MEMBER 로 따로 두고 findMember 가 함께 찾습니다.

import { OFFICIAL_MEMBER } from "./concert.js";

export { OFFICIAL_MEMBER };

export const MEMBERS = [
  { id: "yuni", name: "아야츠노 유니", color: "#ad97f3", channelId: "45e71a76e949e16a34764deb962f9d9f" },
  { id: "huya", name: "사키하네 후야", color: "#5c457f", channelId: "36ddb9bb4f17593b60f1b63cec86611d" },
  { id: "hina", name: "시라유키 히나", color: "#d0a382", channelId: "b044e3a3b9259246bc92e863e7d3f3b8" },
  { id: "mashiro", name: "네네코 마시로", color: "#540a0a", channelId: "4515b179f86b67b4981e16190817c580" },
  { id: "lize", name: "아카네 리제", color: "#7d3635", channelId: "4325b1d5bbc321fad3042306646e2e50" },
  { id: "tabi", name: "아라하시 타비", color: "#a9e5ff", channelId: "a6c4ddb09cdb160478996007bff35296" },
  { id: "shibuki", name: "텐코 시부키", color: "#d7c6e8", channelId: "64d76089fba26b180d9c9e48a32600d9" },
  { id: "rin", name: "아오쿠모 린", color: "#4d7dcd", channelId: "516937b5f85cbf2249ce31b0ad046b0f" },
  { id: "nana", name: "하나코 나나", color: "#ff8ca1", channelId: "4d812b586ff63f8a2946e64fa860bbf5" },
  { id: "riko", name: "유즈하 리코", color: "#8fe1b0", channelId: "8fd39bb8de623317de90654718638b10" },
  { id: "toa", name: "시즈키 토아", color: "#9347a1", channelId: "2299fad4bebb504b0978e1ec08b2f7d3" },
  { id: "rang", name: "코가네 랑", color: "#ffc14b", channelId: "c657aa3592260a2b59669a72ec151936" },
  { id: "hiyori", name: "하나요 히요리", color: "#f4a5c2", channelId: "49d2c3cf8f0b2843d934ec15e82bb54c" },
  { id: "mary", name: "토키노 메리", color: "#efd379", channelId: "792acf9ca28b42918710327e14b06b68" },
  { id: "gangji", name: "강지", color: "#8182b8", channelId: "b5ed5db484d04faf4d150aedd362f34b" },
];

/** id 또는 이름(공백 무시)으로 멤버 찾기. 공식 채널(official)도 찾습니다. 없으면 null. */
export function findMember(key) {
  const raw = String(key == null ? "" : key).trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  const flat = raw.replace(/\s+/g, "");
  return (
    MEMBERS.find((m) => m.id.toLowerCase() === lower) ||
    (OFFICIAL_MEMBER.id === lower || OFFICIAL_MEMBER.name.replace(/\s+/g, "").includes(flat) ? OFFICIAL_MEMBER : null) ||
    MEMBERS.find((m) => m.name.replace(/\s+/g, "") === flat) ||
    MEMBERS.find((m) => m.name.replace(/\s+/g, "").includes(flat)) ||
    null
  );
}

/** '#a9e5ff' -> 11135231 (디스코드 임베드 색) */
export function colorInt(hex) {
  const n = parseInt(String(hex || "").replace("#", ""), 16);
  return Number.isFinite(n) ? n : 0x8b93a7;
}

/** MEMBERS 목록을 id 배열로. 모르는 값은 버린다. */
export function pickMembers(ids) {
  const list = Array.isArray(ids) ? ids : [];
  const out = [];
  for (const id of list) {
    const member = findMember(id);
    if (member && !out.includes(member.id)) out.push(member.id);
  }
  return out;
}
