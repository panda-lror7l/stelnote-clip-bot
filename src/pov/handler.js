// /다른시점 — 디스코드 명령·버튼·선택 상자·입력 창 처리.
//   조회(합방 목록) → 기준 영상·구간 → 시간 변환 → 결과 렌더링 순서로 진행합니다.
//   세션은 프로세스 메모리에만 15분 두고(외부 저장소 없음) 모든 버튼·창의 식별자는 pov: 로 시작합니다.

import {
  ActionRowBuilder,
  ButtonStyle,
  ComponentType,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import {
  NO_RANGE_TEXT,
  STATUS_LABELS,
  computeAllTargets,
  computeShift,
  eventDateRange,
  findEventsForMemberOnDate,
  findView,
  formatTime,
  isDateInputFormat,
  normalizeTimeInput,
  parseDate,
  parseTime,
  partsOf,
  participantIds,
  shiftBack,
} from "./calc.js";
import { loadPovEvents } from "./data.js";
import {
  POV_BUTTON_PREFIX,
  POV_COMMAND_NAME,
  memberColor,
  memberName,
  povEnabled,
  resolveMemberId,
  shortName,
} from "./command.js";
import { povSessions } from "./sessions.js";

export const SESSION_TTL_SEC = 900;
export const POV_PREFIX = POV_BUTTON_PREFIX;
export const ALL_TARGETS = "all";
export const ESTIMATED_NOTE = "첫 프레임 기준 예상 시점이에요 (대기 화면 등에 따라 수 초~수 분 차이 가능)";

// 디스코드 글자 수 제한 — 넘치면 깔끔하게 잘라서 상한 안쪽으로 넣습니다.
const CONTENT_MAX = 2000;
const EMBED_DESC_MAX = 4096;
const FIELD_VALUE_MAX = 1024;
const OPTION_LABEL_MAX = 100;
const OPTION_DESC_MAX = 100;
const BUTTON_LABEL_MAX = 80;
const SELECT_OPTIONS_MAX = 25;
const ROWS_MAX = 5;
const BUTTONS_PER_ROW = 5;
const clip = (value, max) => {
  const text = String(value == null ? "" : value);
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;
};

export const POV_MESSAGES = {
  OFF: "지금은 사용할 수 없어요.",
  GUILD_ONLY: "서버 안에서만 쓸 수 있어요.",
  NO_EVENT: "이날 등록된 합방이 없어요. 다른 날짜를 선택해 주세요.",
  LOOKUP_ERROR: "합방 정보를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.",
  EXPIRED: "요청이 만료됐어요. /다른시점 을 다시 실행해 주세요.",
  NOT_YOURS: "이 요청은 처음 실행한 분만 누를 수 있어요.",
  NOT_FOUND: "요청을 찾지 못했어요. /다른시점 을 다시 실행해 주세요.",
  ALREADY_SHARED: "이미 채널에 공유했어요.",
  NOTHING_TO_SHARE: "공유할 수 있는 공개 결과가 없어요.",
  SHARE_FORBIDDEN: "채널에 공유하지 못했어요. 봇에 이 채널의 메시지 보내기 권한이 있는지 확인해 주세요.",
  SHARE_FAILED: "채널에 공유하지 못했어요. 잠시 뒤 다시 시도해 주세요.",
  SHARED: "채널에 공유했어요.",
  BACK_TOO_EARLY: "영상 시작보다 앞으로는 갈 수 없어요.",
  BAD_TIME_FORMAT: "시간은 01:23:45 처럼 HH:MM:SS 형식으로 적어 주세요.",
  BAD_TIME_RANGE: "시간이 올바르지 않아요. 시는 00~23, 분·초는 00~59 사이로 적어 주세요.",
  BAD_DATE_FORMAT: "날짜를 못 읽었어요. 2026.12.25, 2026-12-25, 20261225 처럼 적어 주세요.",
  BAD_DATE_CALENDAR: "없는 날짜예요. 달력 날짜를 다시 확인해 주세요.",
  UNKNOWN_MEMBER: "멤버를 찾지 못했어요.",
  SAME_MEMBER: "기준 멤버와 다른 멤버를 골라 주세요.",
  NOT_PARTICIPANT: "이 합방에 참여하지 않은 멤버예요.",
  SCENE_PENDING: "이 장면은 아직 보정 전이에요. [시간 입력]으로 재생 시간을 적어 주세요.",
};

const SHARE_FOOTER = { text: "스텔노트 · 비공식 팬 도구" };
const POV_COLOR = 0xa9e5ff;

function ephemeralReply(interaction, content) {
  return interaction.reply({ content, ephemeral: true });
}

function interactionUserId(interaction) {
  return String(
    (interaction && interaction.user && interaction.user.id) ||
      (interaction && interaction.member && interaction.member.user && interaction.member.user.id) ||
      ""
  );
}

function interactionGuildId(interaction) {
  return String((interaction && (interaction.guildId || interaction.guild_id)) || "");
}

function interactionChannelId(interaction) {
  return String((interaction && (interaction.channelId || interaction.channel_id)) || "");
}

export function newSessionId(cryptoImpl = globalThis.crypto) {
  const bytes = new Uint8Array(8);
  if (cryptoImpl && typeof cryptoImpl.getRandomValues === "function") {
    cryptoImpl.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readCommandOptions(interaction) {
  const out = {};
  const options = interaction && interaction.options;
  if (!options || typeof options.getString !== "function") return out;
  for (const name of ["날짜", "멤버", "시간", "대상"]) {
    let value = null;
    try {
      value = options.getString(name);
    } catch {
      value = null;
    }
    if (value != null) out[name] = value;
  }
  return out;
}

function readModalValue(interaction, customId) {
  try {
    const value = interaction && interaction.fields && interaction.fields.getTextInputValue(customId);
    return value == null ? "" : String(value);
  } catch {
    return "";
  }
}

function dateErrorMessage(raw) {
  if (!isDateInputFormat(raw)) return POV_MESSAGES.BAD_DATE_FORMAT;
  return POV_MESSAGES.BAD_DATE_CALENDAR;
}

function timeErrorMessage(raw) {
  if (!/^\d{2}:\d{2}:\d{2}$/.test(normalizeTimeInput(raw).trim())) return POV_MESSAGES.BAD_TIME_FORMAT;
  return POV_MESSAGES.BAD_TIME_RANGE;
}

function kstClock(iso) {
  const ms = Date.parse(String(iso == null ? "" : iso));
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + 9 * 3600 * 1000).toISOString().slice(11, 16);
}

export function eventWhenText(event) {
  const range = eventDateRange(event);
  if (!range) return String((event && event.title) || "");
  const startClock = kstClock(event.start);
  const endClock = kstClock(event.end);
  if (range.startKey === range.endKey) return `${range.startKey} ${startClock}~${endClock}`;
  return `${range.startKey} ${startClock} ~ ${range.endKey} ${endClock}`;
}

function partStateText(part) {
  if (part.deleted) return "삭제된 영상";
  if (!part.published) return "비공개 영상";
  if (part.anchor == null) return STATUS_LABELS.pending;
  return part.status === "verified" ? STATUS_LABELS.verified : part.status === "estimated" ? STATUS_LABELS.estimated : STATUS_LABELS.pending;
}

function sourceViewOf(event, session) {
  return findView(event, session.sourceMember);
}

function chosenPart(event, session) {
  const parts = partsOf(sourceViewOf(event, session));
  if (!parts.length) return null;
  if (parts.length === 1) return parts[0];
  if (session.part == null) return null;
  return parts.find((part) => part.part === session.part) || null;
}

function inferPart(event, session) {
  const parts = partsOf(sourceViewOf(event, session));
  if (!parts.length) return;
  if (parts.length === 1) {
    session.part = parts[0].part;
    return;
  }
  if (session.part != null || session.sourceSec == null) return;
  // 어느 회차의 재생 시간인지 한 가지로만 정해질 때 고릅니다. 겹치면 회차 선택을 받습니다.
  const matches = parts.filter((part) => part.duration != null && session.sourceSec >= 0 && session.sourceSec < part.duration);
  if (matches.length === 1) session.part = matches[0].part;
}

/** [시간 입력] 버튼이 여는 입력 창. */
export function timeModal(sessionId) {
  const input = new TextInputBuilder()
    .setCustomId("시간")
    .setLabel("기준 영상의 재생 시간 (HH:MM:SS)")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(8)
    // 디스코드가 `:22:` 를 서버 이모지 토큰으로 바꿔 넣어도 받도록 넉넉히 둡니다.
    .setMaxLength(64)
    .setPlaceholder("예) 01:23:45");
  return new ModalBuilder()
    .setCustomId(`pov:time_modal:${sessionId}`)
    .setTitle("재생 시간 입력")
    .addComponents(new ActionRowBuilder().addComponents(input));
}

// ---- 화면 만들기 ----

function eventPickerPayload(events, session) {
  const options = events.slice(0, SELECT_OPTIONS_MAX).map((event) => ({
    label: clip(event.title || event.eventId, OPTION_LABEL_MAX),
    value: String(event.eventId),
    description: clip(
      `${eventWhenText(event)} · ${participantIds(event).map(shortName).join(", ")}`,
      OPTION_DESC_MAX
    ),
  }));
  return {
    content: "이 날짜에 합방이 여러 개예요. 어느 합방을 볼까요?",
    embeds: [],
    components: [
      {
        type: ComponentType.ActionRow,
        components: [
          {
            type: ComponentType.StringSelect,
            custom_id: `pov:event:${session.id}`,
            placeholder: "합방 선택",
            min_values: 1,
            max_values: 1,
            options,
          },
        ],
      },
    ],
  };
}

function partPickerPayload(session, parts) {
  const options = parts.slice(0, SELECT_OPTIONS_MAX).map((part) => {
    const end = part.duration != null && part.duration > 0 ? part.duration - 1 : 0;
    return {
      label: clip(`${part.part}회차 · ${formatTime(0)}~${formatTime(end)}`, OPTION_LABEL_MAX),
      value: String(part.part),
      description: clip(partStateText(part), OPTION_DESC_MAX),
    };
  });
  return {
    content: clip(`분할된 다시보기예요. 어느 회차를 볼까요?\n기준 영상: ${memberName(session.sourceMember)}`, CONTENT_MAX),
    embeds: [],
    components: [
      {
        type: ComponentType.ActionRow,
        components: [
          {
            type: ComponentType.StringSelect,
            custom_id: `pov:part:${session.id}`,
            placeholder: "회차 선택",
            min_values: 1,
            max_values: 1,
            options,
          },
        ],
      },
    ],
  };
}

function scenePickerPayload(event, session) {
  const scenes = Array.isArray(event.scenes) ? event.scenes : [];
  const part = chosenPart(event, session);
  const usable = scenes.length > 0 && part && part.anchor != null;
  const rows = [];
  if (usable) {
    const buttons = scenes.slice(0, 16).map((scene, index) => ({
      type: ComponentType.Button,
      style: ButtonStyle.Primary,
      custom_id: `pov:scene:${session.id}:${index}`,
      label: clip(scene.title || `장면 ${index + 1}`, BUTTON_LABEL_MAX),
    }));
    for (let i = 0; i < buttons.length; i += BUTTONS_PER_ROW) {
      rows.push({ type: ComponentType.ActionRow, components: buttons.slice(i, i + BUTTONS_PER_ROW) });
    }
  }
  rows.push({
    type: ComponentType.ActionRow,
    components: [
      {
        type: ComponentType.Button,
        style: ButtonStyle.Secondary,
        custom_id: `pov:time:${session.id}`,
        label: "시간 입력",
      },
    ],
  });

  let content;
  if (!scenes.length) {
    content = "어느 장면을 볼까요?\n등록된 주요 장면이 없어요. [시간 입력]으로 기준 영상의 재생 시간을 적어 주세요.";
  } else if (!usable) {
    content = "어느 장면을 볼까요?\n이 구간은 아직 보정 전이에요. [시간 입력]으로 재생 시간을 적어 주세요.";
  } else {
    const partLabel = partsOf(sourceViewOf(event, session)).length > 1 && part ? ` · ${part.part}회차` : "";
    content = `어느 장면을 볼까요?\n${event.title} · 기준 영상: ${memberName(session.sourceMember)}${partLabel}`;
  }
  return { content: clip(content, CONTENT_MAX), embeds: [], components: rows.slice(0, ROWS_MAX) };
}

function targetPickerPayload(event, session) {
  const targets = ((event && event.views) || [])
    .map((view) => String((view && view.member) || "").toLowerCase())
    .filter((memberId) => memberId && memberId !== session.sourceMember);
  const options = targets.slice(0, SELECT_OPTIONS_MAX).map((memberId) => ({
    label: clip(memberName(memberId), OPTION_LABEL_MAX),
    value: memberId,
  }));
  const rows = [];
  if (options.length) {
    rows.push({
      type: ComponentType.ActionRow,
      components: [
        {
          type: ComponentType.StringSelect,
          custom_id: `pov:target:${session.id}`,
          placeholder: "볼 멤버 선택",
          min_values: 1,
          max_values: 1,
          options,
        },
      ],
    });
  }
  rows.push({
    type: ComponentType.ActionRow,
    components: [
      {
        type: ComponentType.Button,
        style: ButtonStyle.Secondary,
        custom_id: `pov:all:${session.id}`,
        label: "전체 보기",
      },
    ],
  });
  return {
    content: clip(`${shortName(session.sourceMember)} ${formatTime(session.sourceSec)} 기준이에요. 어느 멤버의 시점으로 볼까요?`, CONTENT_MAX),
    embeds: [],
    components: rows,
  };
}

function chunkLinkRows(buttons, maxRows = ROWS_MAX) {
  const rows = [];
  for (let i = 0; i < buttons.length && rows.length < maxRows; i += BUTTONS_PER_ROW) {
    rows.push({ type: ComponentType.ActionRow, components: buttons.slice(i, i + BUTTONS_PER_ROW) });
  }
  return rows;
}

function linkButtonFor(result, { suffix = "다시보기" } = {}) {
  const name = shortName(result.targetMember);
  const label = result.status === "estimated" ? `${name} ${suffix} (예상)` : `${name} ${suffix}`;
  return {
    type: ComponentType.Button,
    style: ButtonStyle.Link,
    label: clip(label, BUTTON_LABEL_MAX),
    url: result.link,
  };
}

function singleResultPayload({ event, session }) {
  const result = computeShift({
    event,
    sourceMember: session.sourceMember,
    sourceSec: session.sourceSec,
    targetMember: session.targetMember,
    part: session.part,
  });
  const srcShort = shortName(session.sourceMember);
  const tgtShort = shortName(session.targetMember);
  const targetSec = result.targetSec;
  const lines = [];

  if (targetSec != null) {
    lines.push(`${srcShort} ${formatTime(result.sourceSec)} → ${tgtShort} ${formatTime(targetSec)}`);
    if (result.status === "verified") {
      lines.push(`같은 장면을 찾았어요. 자동으로 이동하지 않으면 ${formatTime(targetSec)}부터 재생해 주세요.`);
    } else if (result.status === "estimated") {
      lines.push(ESTIMATED_NOTE);
      lines.push(`자동으로 이동하지 않으면 ${formatTime(targetSec)}부터 재생해 주세요.`);
    } else {
      lines.push("아직 보정 전이에요.");
    }
    if (result.reason === "private") lines.push(`${tgtShort} 다시보기는 비공개라 링크를 만들지 않았어요.`);
    else if (result.reason === "deleted") lines.push(`${tgtShort} 다시보기는 삭제돼 링크를 만들지 않았어요.`);
    else if (result.reason === "no_video") lines.push("등록된 영상 ID 가 없어 링크를 만들지 않았어요.");
  } else if (result.reason === "not_participant") {
    lines.push(`${tgtShort} 님은 이 합방에 참여하지 않았어요.`);
  } else if (result.reason === "missing_segment") {
    lines.push(`${srcShort} ${formatTime(result.sourceSec)} → ${tgtShort} ${NO_RANGE_TEXT}`);
    lines.push(`${tgtShort} 다시보기에는 이 회차 구간이 없어요.`);
  } else if (result.reason === "pending") {
    lines.push(`${srcShort} ${formatTime(result.sourceSec)} → ${tgtShort}`);
    lines.push("아직 보정 전이에요.");
  } else {
    lines.push(`${srcShort} ${formatTime(result.sourceSec)} → ${tgtShort} ${NO_RANGE_TEXT}`);
    lines.push("이 시간과 이어지는 장면이 대상 영상에 없어요.");
  }

  const statusText =
    result.statusLabel ||
    (result.reason === "missing_segment" || result.reason === "out_of_range"
      ? NO_RANGE_TEXT
      : result.reason === "not_participant"
        ? "참여하지 않음"
        : STATUS_LABELS.pending);

  const fields = [
    { name: "합방", value: clip(`${event.title} · ${eventWhenText(event)}`, FIELD_VALUE_MAX), inline: false },
    { name: "기준 영상", value: clip(`${memberName(session.sourceMember)} · ${formatTime(session.sourceSec)}`, FIELD_VALUE_MAX), inline: true },
    {
      name: "대상",
      value: clip(`${memberName(session.targetMember)}${targetSec != null ? ` · ${formatTime(targetSec)}` : ""}`, FIELD_VALUE_MAX),
      inline: true,
    },
    { name: "보정 상태", value: clip(statusText, FIELD_VALUE_MAX), inline: true },
  ];

  const embed = {
    title: "🔎 다른 시점",
    color: memberColor(session.targetMember, POV_COLOR),
    description: clip(lines.join("\n"), EMBED_DESC_MAX),
    fields,
  };

  const rows = [];
  if (result.link) {
    const label =
      result.status === "estimated" ? `${tgtShort} 다시보기 (예상)` : `${tgtShort} 다시보기 열기`;
    rows.push({
      type: ComponentType.ActionRow,
      components: [
        {
          type: ComponentType.Button,
          style: ButtonStyle.Link,
          label: clip(label, BUTTON_LABEL_MAX),
          url: result.link,
        },
      ],
    });
  }
  const actions = [
    { type: ComponentType.Button, style: ButtonStyle.Secondary, custom_id: `pov:back:${session.id}`, label: "10초 전" },
    { type: ComponentType.Button, style: ButtonStyle.Secondary, custom_id: `pov:change:${session.id}`, label: "시점 변경" },
  ];
  if (result.link) {
    actions.push({ type: ComponentType.Button, style: ButtonStyle.Primary, custom_id: `pov:share:${session.id}`, label: "채널에 공유" });
  }
  rows.push({ type: ComponentType.ActionRow, components: actions });

  return { content: clip(lines[0], CONTENT_MAX), embeds: [embed], components: rows.slice(0, ROWS_MAX) };
}

function allResultPayload({ event, session }) {
  const results = computeAllTargets({
    event,
    sourceMember: session.sourceMember,
    sourceSec: session.sourceSec,
    part: session.part,
  });
  const srcShort = shortName(session.sourceMember);

  if (!results.length) {
    return {
      content: "이 합방에는 함께한 다른 멤버가 없어요.",
      embeds: [],
      components: [
        {
          type: ComponentType.ActionRow,
          components: [
            { type: ComponentType.Button, style: ButtonStyle.Secondary, custom_id: `pov:back:${session.id}`, label: "10초 전" },
            { type: ComponentType.Button, style: ButtonStyle.Secondary, custom_id: `pov:change:${session.id}`, label: "시점 변경" },
          ],
        },
      ],
    };
  }

  const lines = results.map((result) => {
    const name = shortName(result.targetMember);
    if (result.targetSec != null) {
      const label = result.link
        ? result.statusLabel
        : result.reason === "private"
          ? "비공개"
          : result.reason === "deleted"
            ? "삭제됨"
            : result.reason === "pending"
              ? STATUS_LABELS.pending
              : result.statusLabel;
      return `${name} — ${formatTime(result.targetSec)} (${label})`;
    }
    if (result.reason === "pending") return `${name} — ${STATUS_LABELS.pending}`;
    return `${name} — ${NO_RANGE_TEXT}`;
  });
  const hasEstimated = results.some((result) => result.link && result.status === "estimated");
  const description = clip(`${lines.join("\n")}${hasEstimated ? `\n\n${ESTIMATED_NOTE}` : ""}`, EMBED_DESC_MAX);

  const embed = {
    title: "🔎 다른 시점 · 전체 보기",
    color: POV_COLOR,
    description,
    fields: [
      { name: "합방", value: clip(`${event.title} · ${eventWhenText(event)}`, FIELD_VALUE_MAX), inline: false },
      { name: "기준 영상", value: clip(`${memberName(session.sourceMember)} · ${formatTime(session.sourceSec)}`, FIELD_VALUE_MAX), inline: true },
    ],
  };

  // 링크 버튼은 한 줄에 5개, 최대 4줄까지(나머지 한 줄은 아래 동작 버튼이 씁니다).
  const linkButtons = results.filter((result) => result.link).slice(0, BUTTONS_PER_ROW * (ROWS_MAX - 1)).map((result) => linkButtonFor(result));
  const linkRows = chunkLinkRows(linkButtons, ROWS_MAX - 1);
  const rows = [...linkRows];

  const actions = [
    { type: ComponentType.Button, style: ButtonStyle.Secondary, custom_id: `pov:back:${session.id}`, label: "10초 전" },
    { type: ComponentType.Button, style: ButtonStyle.Secondary, custom_id: `pov:change:${session.id}`, label: "시점 변경" },
  ];
  if (linkButtons.length) {
    actions.push({ type: ComponentType.Button, style: ButtonStyle.Primary, custom_id: `pov:share:${session.id}`, label: "채널에 공유" });
  }
  rows.push({ type: ComponentType.ActionRow, components: actions });

  return {
    content: clip(`${srcShort} ${formatTime(session.sourceSec)} 기준 · 멤버별 같은 장면이에요. 자동으로 이동하지 않으면 표시된 시간부터 재생해 주세요.`, CONTENT_MAX),
    embeds: [embed],
    components: rows.slice(0, ROWS_MAX),
  };
}

function stagePayload({ event, session }) {
  const parts = partsOf(sourceViewOf(event, session));
  if (parts.length > 1 && session.part == null) return partPickerPayload(session, parts);
  if (session.sourceSec == null) return scenePickerPayload(event, session);
  if (session.targetMember == null) return targetPickerPayload(event, session);
  if (session.targetMember === ALL_TARGETS) return allResultPayload({ event, session });
  return singleResultPayload({ event, session });
}

/** 채널에 공유할 공개 메시지 — 공개된 다시보기 링크가 하나도 없으면 null.
 *  예상 시점(estimated) 링크를 실을 때는 첫 프레임 기준이라는 안내를 같이 붙입니다. */
export function buildSharePayload({ event, session }) {
  const srcShort = shortName(session.sourceMember);
  const baseFields = [
    { name: "합방", value: clip(`${event.title} · ${eventWhenText(event)}`, FIELD_VALUE_MAX), inline: false },
    { name: "기준 영상", value: clip(`${memberName(session.sourceMember)} · ${formatTime(session.sourceSec)}`, FIELD_VALUE_MAX), inline: true },
  ];

  if (session.targetMember === ALL_TARGETS) {
    const results = computeAllTargets({
      event,
      sourceMember: session.sourceMember,
      sourceSec: session.sourceSec,
      part: session.part,
    }).filter((result) => result.link);
    if (!results.length) return null;
    const lines = results.map((result) => `${shortName(result.targetMember)} — ${formatTime(result.targetSec)} (${result.statusLabel})`);
    const hasEstimated = results.some((result) => result.status === "estimated");
    const linkButtons = results.slice(0, BUTTONS_PER_ROW * ROWS_MAX).map((result) => linkButtonFor(result));
    return {
      content: clip(`${srcShort} ${formatTime(session.sourceSec)} 기준 · 멤버별 같은 장면이에요.`, CONTENT_MAX),
      embeds: [
        {
          title: "🔎 다른 시점 · 전체 보기",
          color: POV_COLOR,
          description: clip(`${lines.join("\n")}${hasEstimated ? `\n\n${ESTIMATED_NOTE}` : ""}`, EMBED_DESC_MAX),
          fields: baseFields,
          footer: SHARE_FOOTER,
        },
      ],
      components: chunkLinkRows(linkButtons, ROWS_MAX),
    };
  }

  const result = computeShift({
    event,
    sourceMember: session.sourceMember,
    sourceSec: session.sourceSec,
    targetMember: session.targetMember,
    part: session.part,
  });
  if (!result.link) return null;
  const tgtShort = shortName(result.targetMember);
  const timeLine = `${srcShort} ${formatTime(result.sourceSec)} → ${tgtShort} ${formatTime(result.targetSec)}`;
  const detailLine =
    result.status === "estimated"
      ? `${ESTIMATED_NOTE}\n자동으로 이동하지 않으면 ${formatTime(result.targetSec)}부터 재생해 주세요.`
      : `같은 장면을 찾았어요. 자동으로 이동하지 않으면 ${formatTime(result.targetSec)}부터 재생해 주세요.`;
  const label = result.status === "estimated" ? `${tgtShort} 다시보기 (예상)` : `${tgtShort} 다시보기 열기`;
  return {
    content: clip(timeLine, CONTENT_MAX),
    embeds: [
      {
        title: "🔎 다른 시점",
        color: memberColor(result.targetMember, POV_COLOR),
        description: clip(`${timeLine}\n${detailLine}`, EMBED_DESC_MAX),
        fields: baseFields,
        footer: SHARE_FOOTER,
      },
    ],
    components: [
      {
        type: ComponentType.ActionRow,
        components: [
          {
            type: ComponentType.Button,
            style: ButtonStyle.Link,
            label: clip(label, BUTTON_LABEL_MAX),
            url: result.link,
          },
        ],
      },
    ],
  };
}

// ---- 명령 ----

export async function povCommand({
  interaction,
  env = process.env,
  now = Date.now(),
  loadEvents = loadPovEvents,
  sessions = povSessions,
} = {}) {
  if (!povEnabled(env)) return ephemeralReply(interaction, POV_MESSAGES.OFF);
  const guildId = interactionGuildId(interaction);
  if (!guildId) return ephemeralReply(interaction, POV_MESSAGES.GUILD_ONLY);
  const userId = interactionUserId(interaction);
  if (!userId) return ephemeralReply(interaction, POV_MESSAGES.NOT_FOUND);

  const options = readCommandOptions(interaction);
  const dateRaw = String(options["날짜"] == null ? "" : options["날짜"]).trim();
  const date = parseDate(dateRaw);
  if (!date) return ephemeralReply(interaction, dateErrorMessage(dateRaw));

  const sourceMember = resolveMemberId(options["멤버"]);
  if (!sourceMember) return ephemeralReply(interaction, POV_MESSAGES.UNKNOWN_MEMBER);

  let targetMember = null;
  if (options["대상"] != null && String(options["대상"]).trim() !== "") {
    targetMember = resolveMemberId(options["대상"]);
    if (!targetMember) return ephemeralReply(interaction, POV_MESSAGES.UNKNOWN_MEMBER);
    if (targetMember === sourceMember) return ephemeralReply(interaction, POV_MESSAGES.SAME_MEMBER);
  }

  let sourceSec = null;
  const timeRaw = options["시간"] == null ? "" : String(options["시간"]).trim();
  if (timeRaw !== "") {
    sourceSec = parseTime(timeRaw);
    if (sourceSec == null) return ephemeralReply(interaction, timeErrorMessage(timeRaw));
  }

  let events;
  try {
    events = loadEvents({ env });
  } catch {
    return ephemeralReply(interaction, POV_MESSAGES.LOOKUP_ERROR);
  }
  const matches = findEventsForMemberOnDate(Array.isArray(events) ? events : [], date.key, sourceMember);
  if (!matches.length) return ephemeralReply(interaction, POV_MESSAGES.NO_EVENT);

  const session = {
    id: newSessionId(),
    userId,
    guildId,
    channelId: interactionChannelId(interaction),
    dateKey: date.key,
    sourceMember,
    eventId: null,
    part: null,
    sourceSec,
    targetMember,
    shared: false,
    createdAt: now,
    expiresAt: now + SESSION_TTL_SEC * 1000,
  };

  if (matches.length > 1) {
    sessions.save(session);
    return interaction.reply({ ...eventPickerPayload(matches, session), ephemeral: true });
  }

  const event = matches[0];
  session.eventId = event.eventId;
  inferPart(event, session);
  sessions.save(session);
  return interaction.reply({ ...stagePayload({ event, session }), ephemeral: true });
}

// ---- 버튼·선택 상자 ----

export async function handlePovComponent({
  interaction,
  env = process.env,
  now = Date.now(),
  loadEvents = loadPovEvents,
  sessions = povSessions,
} = {}) {
  if (!povEnabled(env)) return ephemeralReply(interaction, POV_MESSAGES.OFF);
  const customId = String((interaction && interaction.customId) || "");
  const parts = customId.split(":");
  if (parts[0] !== "pov") return ephemeralReply(interaction, POV_MESSAGES.NOT_FOUND);
  const action = parts[1];
  const sessionId = parts[2];

  const session = sessions.get(sessionId, now);
  if (!session) return ephemeralReply(interaction, POV_MESSAGES.EXPIRED);
  const userId = interactionUserId(interaction);
  if (!userId || userId !== session.userId) return ephemeralReply(interaction, POV_MESSAGES.NOT_YOURS);

  const values = Array.isArray(interaction && interaction.values) ? interaction.values : [];
  const firstValue = values.length ? String(values[0]) : "";

  let events;
  try {
    events = loadEvents({ env });
  } catch {
    return ephemeralReply(interaction, POV_MESSAGES.LOOKUP_ERROR);
  }
  const list = Array.isArray(events) ? events : [];

  // 합방 선택 — 아직 eventId 가 세션에 없습니다.
  if (action === "event") {
    const event = findEventsForMemberOnDate(list, session.dateKey, session.sourceMember).find(
      (candidate) => candidate.eventId === firstValue
    );
    if (!event) return ephemeralReply(interaction, POV_MESSAGES.NOT_FOUND);
    session.eventId = event.eventId;
    session.part = null;
    inferPart(event, session);
    sessions.save(session);
    return interaction.update(stagePayload({ event, session }));
  }

  const event = list.find((candidate) => candidate && candidate.eventId === session.eventId);
  if (!event) return ephemeralReply(interaction, POV_MESSAGES.NOT_FOUND);

  if (action === "time") {
    return interaction.showModal(timeModal(session.id));
  }

  if (action === "part") {
    const wanted = Number(firstValue);
    const part = partsOf(sourceViewOf(event, session)).find((candidate) => candidate.part === wanted);
    if (!part) return ephemeralReply(interaction, POV_MESSAGES.NOT_FOUND);
    session.part = part.part;
    sessions.save(session);
    return interaction.update(stagePayload({ event, session }));
  }

  if (action === "scene") {
    const index = Number(parts[3]);
    const scenes = Array.isArray(event.scenes) ? event.scenes : [];
    const scene = Number.isInteger(index) && index >= 0 ? scenes[index] : null;
    if (!scene) return ephemeralReply(interaction, POV_MESSAGES.NOT_FOUND);
    const part = chosenPart(event, session);
    if (!part || part.anchor == null) return ephemeralReply(interaction, POV_MESSAGES.SCENE_PENDING);
    const delta = Number.isInteger(scene.delta) ? scene.delta : 0;
    session.sourceSec = part.anchor + delta;
    sessions.save(session);
    return interaction.update(stagePayload({ event, session }));
  }

  if (action === "target") {
    const memberId = resolveMemberId(firstValue);
    const view = memberId ? findView(event, memberId) : null;
    if (!view || memberId === session.sourceMember) return ephemeralReply(interaction, POV_MESSAGES.NOT_PARTICIPANT);
    session.targetMember = memberId;
    sessions.save(session);
    return interaction.update(stagePayload({ event, session }));
  }

  if (action === "all") {
    session.targetMember = ALL_TARGETS;
    sessions.save(session);
    return interaction.update(stagePayload({ event, session }));
  }

  if (action === "back") {
    const next = shiftBack(session.sourceSec, 10);
    if (next == null) return ephemeralReply(interaction, POV_MESSAGES.BACK_TOO_EARLY);
    session.sourceSec = next;
    sessions.save(session);
    return interaction.update(stagePayload({ event, session }));
  }

  if (action === "change") {
    session.targetMember = null;
    sessions.save(session);
    return interaction.update(targetPickerPayload(event, session));
  }

  if (action === "share") {
    return shareResult({ interaction, session, event, sessions });
  }

  return ephemeralReply(interaction, POV_MESSAGES.NOT_FOUND);
}

async function shareResult({ interaction, session, event, sessions }) {
  if (session.targetMember == null) return ephemeralReply(interaction, POV_MESSAGES.NOT_FOUND);
  if (session.shared) return ephemeralReply(interaction, POV_MESSAGES.ALREADY_SHARED);

  const payload = buildSharePayload({ event, session });
  if (!payload) return ephemeralReply(interaction, POV_MESSAGES.NOTHING_TO_SHARE);

  const channel = interaction && interaction.channel;
  if (!channel || typeof channel.send !== "function") return ephemeralReply(interaction, POV_MESSAGES.SHARE_FAILED);

  // 연타로 두 번 올라가지 않게 올리기 전에 공유 표시를 남깁니다.
  session.shared = true;
  sessions.save(session);

  let ok = false;
  let forbidden = false;
  try {
    await channel.send({ ...payload, allowedMentions: { parse: [] } });
    ok = true;
  } catch (error) {
    const status = Number(error && (error.status || error.httpStatus)) || 0;
    const code = Number(error && error.code) || 0;
    forbidden = status === 403 || status === 404 || code === 50013 || code === 50001 || code === 10003;
    ok = false;
  }

  if (!ok) {
    session.shared = false;
    sessions.save(session);
    return ephemeralReply(interaction, forbidden ? POV_MESSAGES.SHARE_FORBIDDEN : POV_MESSAGES.SHARE_FAILED);
  }
  return ephemeralReply(interaction, POV_MESSAGES.SHARED);
}

// ---- 입력 창 ----

export async function handlePovModal({
  interaction,
  env = process.env,
  now = Date.now(),
  loadEvents = loadPovEvents,
  sessions = povSessions,
} = {}) {
  if (!povEnabled(env)) return ephemeralReply(interaction, POV_MESSAGES.OFF);
  const customId = String((interaction && interaction.customId) || "");
  if (!customId.startsWith("pov:time_modal:")) return ephemeralReply(interaction, POV_MESSAGES.NOT_FOUND);
  const sessionId = customId.split(":")[2];

  const session = sessions.get(sessionId, now);
  if (!session) return ephemeralReply(interaction, POV_MESSAGES.EXPIRED);
  const userId = interactionUserId(interaction);
  if (!userId || userId !== session.userId) return ephemeralReply(interaction, POV_MESSAGES.NOT_YOURS);

  const raw = readModalValue(interaction, "시간");
  const sourceSec = parseTime(raw);
  if (sourceSec == null) return ephemeralReply(interaction, timeErrorMessage(raw));

  let events;
  try {
    events = loadEvents({ env });
  } catch {
    return ephemeralReply(interaction, POV_MESSAGES.LOOKUP_ERROR);
  }
  const event = (Array.isArray(events) ? events : []).find((candidate) => candidate && candidate.eventId === session.eventId);
  if (!event) return ephemeralReply(interaction, POV_MESSAGES.NOT_FOUND);

  session.sourceSec = sourceSec;
  inferPart(event, session);
  sessions.save(session);
  return interaction.update(stagePayload({ event, session }));
}

// ---- 라우팅 ----

/** 이 상호작용이 /다른시점 채팅 명령인지. */
export function isPovChatCommand(interaction) {
  return Boolean(
    interaction &&
      typeof interaction.isChatInputCommand === "function" &&
      interaction.isChatInputCommand() &&
      interaction.commandName === POV_COMMAND_NAME
  );
}

/** 이 상호작용이 pov: 로 시작하는 버튼·선택 상자·입력 창인지. */
export function isPovComponentInteraction(interaction) {
  if (!interaction) return false;
  const customId = String(interaction.customId || "");
  if (!customId.startsWith(POV_PREFIX)) return false;
  const modal = typeof interaction.isModalSubmit === "function" && interaction.isModalSubmit();
  const button = typeof interaction.isButton === "function" && interaction.isButton();
  const select =
    (typeof interaction.isStringSelectMenu === "function" && interaction.isStringSelectMenu()) ||
    (typeof interaction.isAnySelectMenu === "function" && interaction.isAnySelectMenu());
  return Boolean(modal || button || select);
}

/** 라우터가 넘긴 /다른시점 상호작용 하나를 종류별 처리로 보냅니다. */
export async function handlePovInteraction({
  interaction,
  env = process.env,
  now = Date.now(),
  loadEvents = loadPovEvents,
  sessions = povSessions,
} = {}) {
  const isModal = typeof interaction.isModalSubmit === "function" && interaction.isModalSubmit();
  if (isModal) return handlePovModal({ interaction, env, now, loadEvents, sessions });
  const isCommand = typeof interaction.isChatInputCommand === "function" && interaction.isChatInputCommand();
  if (isCommand) return povCommand({ interaction, env, now, loadEvents, sessions });
  return handlePovComponent({ interaction, env, now, loadEvents, sessions });
}
