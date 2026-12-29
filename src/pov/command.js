// /다른시점 명령 정의 — 전역 commandDefinitions() 에는 넣지 않고, POV_GUILD_ID 로 지정한
// 테스트 서버에만 따로 붙입니다.
//   /다른시점 날짜:2026.12.25 멤버:<기준 영상의 멤버> [시간:HH:MM:SS] [대상:<볼 멤버>]
//   날짜는 2026.12.25 / 2026-12-25 / 20261225 / 26.12.25 를 모두 받습니다.

import { commandDefinitions } from "../commands.js";
import { MEMBERS, colorInt } from "../members.js";

export const POV_COMMAND_NAME = "다른시점";
export const POV_BUTTON_PREFIX = "pov:";

/** ENABLE_POV === "1" 일 때만 명령·버튼·입력 창이 동작합니다. */
export function povEnabled(env) {
  return String((env && env.ENABLE_POV) || "") === "1";
}

function memberChoices() {
  return MEMBERS.map((member) => ({ name: member.name, value: member.id }));
}

export const POV_COMMAND = {
  name: POV_COMMAND_NAME,
  description: "같은 합방 장면을 다른 멤버의 다시보기 시점으로 찾아 줘요",
  type: 1,
  dm_permission: false,
  options: [
    {
      type: 3,
      name: "날짜",
      description: "합방 날짜 (한국 시간, 예: 2026.12.25 / 2026-12-25 / 20261225)",
      required: true,
      min_length: 8,
      max_length: 12,
    },
    {
      type: 3,
      name: "멤버",
      description: "지금 보고 있는 기준 영상의 멤버",
      required: true,
      choices: memberChoices(),
    },
    {
      type: 3,
      name: "시간",
      description: "기준 영상의 재생 시간 (HH:MM:SS, 비우면 주요 장면에서 골라요)",
      required: false,
      min_length: 8,
      // 디스코드가 `01:22:32` 의 `:22:` 를 서버 이모지 토큰으로 바꿔 보내도(25자~) 받도록 넉넉히 둡니다.
      max_length: 64,
    },
    {
      type: 3,
      name: "대상",
      description: "같은 장면을 볼 멤버 (비우면 다음 화면에서 골라요)",
      required: false,
      choices: memberChoices(),
    },
  ],
};

/** 테스트 서버에만 등록할 명령 목록. */
export const POV_GUILD_COMMANDS = [POV_COMMAND];

function memberById(memberId) {
  const id = String(memberId == null ? "" : memberId).trim().toLowerCase();
  if (!id) return null;
  return MEMBERS.find((member) => String(member.id).toLowerCase() === id) || null;
}

export function memberName(id) {
  const member = memberById(id);
  return member ? member.name : String(id || "알 수 없는 멤버");
}

export function memberColor(id, fallback = 0x8b95a1) {
  const member = memberById(id);
  if (!member || !/^#[0-9a-f]{6}$/i.test(member.color)) return fallback;
  return colorInt(member.color);
}

/** 멤버 표시 이름의 끝부분("아라하시 타비" → "타비"). 짧은 이름이 없으면 전체 이름. */
export function shortName(memberId) {
  const full = memberName(memberId);
  const words = String(full || "").trim().split(/\s+/).filter(Boolean);
  return words.length ? words[words.length - 1] : String(memberId || "");
}

/** 멤버 ID·전체 이름·짧은 이름 어느 쪽으로 와도 멤버 ID 하나로 맞춥니다. */
export function resolveMemberId(value) {
  const text = String(value == null ? "" : value).trim();
  if (!text) return "";
  const lower = text.toLowerCase();
  for (const member of MEMBERS) {
    if (String(member.id).toLowerCase() === lower) return member.id;
    if (String(member.name).toLowerCase() === lower) return member.id;
    if (shortName(member.id).toLowerCase() === lower) return member.id;
  }
  return "";
}

/** POV_GUILD_ID 값을 서버 ID 목록으로 나눕니다(쉼표나 공백으로 여러 개). */
export function povGuildIds(env) {
  const raw = String((env && env.POV_GUILD_ID) || "");
  return new Set(
    raw
      .split(/[\s,]+/)
      .map((id) => id.trim())
      .filter(Boolean)
  );
}

/**
 * 이 서버에 등록할 명령 목록. ENABLE_POV=1 이고 POV_GUILD_ID 목록에 그 서버가 있을 때만
 * /다른시점 을 더합니다(전역 등록·목록에 없는 서버 등록 없음).
 */
export function guildCommandDefinitions(guildId, env = process.env) {
  const base = commandDefinitions();
  if (!povEnabled(env)) return base;
  if (povGuildIds(env).has(String(guildId || "").trim())) return [...base, POV_COMMAND];
  return base;
}
