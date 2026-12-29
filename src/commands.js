// 슬래시 커맨드 정의와 응답 문구.
//
//   /하이라이트 설정  채널·멤버(전체 또는 골라서)·알림 방식·민감도·멘션·역할
//   /하이라이트 보기  최근 하이라이트 (최신순 / 화력순)
//   /하이라이트 상태  지금 무엇을 감시하는지
//   /하이라이트 내설정 이 서버의 현재 설정 한 장
//   /하이라이트 방해금지 야간 방해금지 시간대 (KST)
//   /하이라이트 끄기  이 서버 구독 해제
//   /봇 공지받기      봇 공지 받기/받지 않기 + 채널·멘션·역할
//   /대시보드        수집기·치지직 연결·메모리·가동 시간 한 장
//   /제보             버그·건의·문의를 운영자에게

import { MEMBERS, findMember } from "./members.js";
import { REPORT_BODY_MAX, REPORT_BODY_MIN, REPORT_CHOICES } from "./report.js";
import { videoUrl } from "./chzzk.js";
import { MODE_CHOICES, MODE_DEFAULT, MODE_LABEL, modeSendsRealtime } from "./modes.js";
import { kstDateTime, stamp, oneLine } from "./util.js";
import { recordEvent, actorNameOf, guildNameOf } from "./events.js";
import { SENSITIVITY_CHOICES, SENSITIVITY_DEFAULT, normalizeSensitivity, sensitivityLabel } from "./sensitivity.js";
import { MENTION_CHOICES, MENTION_DEFAULT, normalizeMentionType, describeMention, cleanId } from "./mentions.js";
import { describeQuiet, normalizeQuietHours, QUIET_OFF } from "./quiet.js";
import { bestPeak } from "./peaks.js";
import { packLinkRows } from "./vodlink.js";
import { clipTagBadge } from "./tagBadge.js";

// `/하이라이트 보기` 가 훑을 최근 세션 수. 저장된 방송이 이보다 많아도 하이라이트가 있는
// 방송은 사실상 여기 안에 들어온다(한 번에 500개를 넘게 쌓이지 않는다).
const HIGHLIGHT_SCAN = 500;

export const MEMBER_CHOICES = [
  { name: "전체 멤버", value: "all" },
  ...MEMBERS.map((m) => ({ name: m.name, value: m.id })),
];

export const SORT_CHOICES = [
  { name: "최신순", value: "latest" },
  { name: "화력순", value: "fire" },
];

/** `/봇 공지받기` 의 `알림` 선택지. */
export const RECEIVE_CHOICES = [
  { name: "받기", value: "on" },
  { name: "받지 않기", value: "off" },
];

/** 역할 이름을 저장할 때 쓰는 짧은 한 줄(100자) — `/서버현황` 에 그대로 보여 준다. */
function roleNameText(value) {
  return String(value == null ? "" : value)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
}

export { MODE_CHOICES, MODE_LABEL, SENSITIVITY_CHOICES, MENTION_CHOICES, bestPeak };

export function commandDefinitions() {
  return [
    {
      name: "하이라이트",
      description: "치지직 방송의 하이라이트 시점을 받아요",
      dm_permission: false,
      options: [
        {
          type: 1,
          name: "설정",
          description: "이 서버에서 받을 멤버와 채널을 정해요",
          options: [
            {
              type: 7,
              name: "채널",
              description: "하이라이트를 받을 채널",
              required: true,
              channel_types: [0, 5],
            },
            {
              type: 3,
              name: "멤버",
              description: "전체 멤버 또는 이름 여러 개(쉼표로 구분)",
              required: true,
              autocomplete: true,
            },
            {
              type: 3,
              name: "알림",
              description: "언제 보낼지 (기본: 실시간 + 방종 요약)",
              required: false,
              choices: MODE_CHOICES,
            },
            {
              type: 3,
              name: "민감도",
              description: "실시간 알림을 얼마나 자주 보낼지 (기본: 보통)",
              required: false,
              choices: SENSITIVITY_CHOICES,
            },
            {
              type: 3,
              name: "멘션",
              description: "실시간 알림·방종 요약에 함께 ping 할 대상 (기본: 없음)",
              required: false,
              choices: MENTION_CHOICES,
            },
            {
              type: 8,
              name: "역할",
              description: "`멘션: 원하는 역할` 일 때 ping 할 역할",
              required: false,
            },
          ],
        },
        {
          type: 1,
          name: "보기",
          description: "최근 하이라이트를 봐요",
          options: [
            {
              type: 3,
              name: "멤버",
              description: "한 멤버만 볼 때",
              required: false,
              choices: MEMBER_CHOICES,
            },
            {
              type: 4,
              name: "개수",
              description: "몇 개 볼지 (기본 5)",
              required: false,
              min_value: 1,
              max_value: 10,
            },
            {
              type: 3,
              name: "정렬",
              description: "어떤 순서로 볼지 (기본: 최신순)",
              required: false,
              choices: SORT_CHOICES,
            },
          ],
        },
        { type: 1, name: "상태", description: "지금 감시 중인 방송을 봐요" },
        { type: 1, name: "내설정", description: "이 서버의 현재 설정을 한눈에 봐요" },
        {
          type: 1,
          name: "방해금지",
          description: "이 시간에는 실시간 알림을 조용히 건너뛰어요 (KST)",
          options: [
            {
              type: 4,
              name: "시작",
              description: "방해금지 시작 시각 (KST 0~23시)",
              required: false,
              min_value: 0,
              max_value: 23,
            },
            {
              type: 4,
              name: "종료",
              description: "방해금지 종료 시각 (KST 0~23시 · 이 시각 전까지)",
              required: false,
              min_value: 0,
              max_value: 23,
            },
            {
              type: 5,
              name: "끄기",
              description: "방해금지를 끌 때 true",
              required: false,
            },
          ],
        },
        { type: 1, name: "끄기", description: "이 서버에서 하이라이트 알림을 끄어요" },
      ],
    },
    {
      name: "봇",
      description: "봇 공지·업데이트를 받을지, 누구를 ping 할지 정해요",
      dm_permission: false,
      options: [
        {
          type: 1,
          name: "공지받기",
          description: "봇 공지 수신을 켜거나 끄고 ping 대상을 정해요",
          options: [
            {
              type: 3,
              name: "알림",
              description: "이 서버가 봇 공지를 받을지",
              required: true,
              choices: RECEIVE_CHOICES,
            },
            {
              type: 7,
              name: "채널",
              description: "공지를 받을 채널 (비우면 지금 이 채널 · 텍스트/공지 채널)",
              required: false,
              channel_types: [0, 5],
            },
            {
              type: 3,
              name: "멘션",
              description: "공지와 함께 ping 할 대상 (비우면 기존 설정 유지)",
              required: false,
              choices: MENTION_CHOICES,
            },
            {
              type: 8,
              name: "역할",
              description: "`멘션: 원하는 역할` 일 때 ping 할 역할",
              required: false,
            },
          ],
        },
      ],
    },
    {
      name: "대시보드",
      description: "봇이 지금 잘 돌고 있는지 한눈에 봐요",
      dm_permission: false,
    },
    {
      name: "제보",
      description: "버그·건의·문의를 운영자에게 보내요",
      dm_permission: false,
      options: [
        {
          type: 3,
          name: "내용",
          description: "어떤 점이 불편했는지, 무엇을 바꾸면 좋을지 적어 주세요",
          required: true,
          min_length: REPORT_BODY_MIN,
          max_length: REPORT_BODY_MAX,
        },
        {
          type: 3,
          name: "유형",
          description: "제보 종류 (비우면 기타)",
          required: false,
          choices: REPORT_CHOICES,
        },
      ],
    },
  ];
}

/** 상호작용 options 에서 안전하게 하나씩 꺼낸다(없는 메서드면 null). */
function optString(interaction, name) {
  const options = interaction && interaction.options;
  if (!options || typeof options.getString !== "function") return null;
  const value = options.getString(name);
  return value == null ? null : String(value);
}

function optInteger(interaction, name) {
  const options = interaction && interaction.options;
  if (!options || typeof options.getInteger !== "function") return null;
  const value = options.getInteger(name);
  return value == null ? null : Number(value);
}

function optBoolean(interaction, name) {
  const options = interaction && interaction.options;
  if (!options || typeof options.getBoolean !== "function") return null;
  const value = options.getBoolean(name);
  return value == null ? null : Boolean(value);
}

function optRole(interaction, name) {
  const options = interaction && interaction.options;
  if (!options || typeof options.getRole !== "function") return null;
  try {
    return options.getRole(name) || null;
  } catch (e) {
    return null;
  }
}

function optChannel(interaction, name) {
  const options = interaction && interaction.options;
  if (!options || typeof options.getChannel !== "function") return null;
  try {
    return options.getChannel(name) || null;
  } catch (e) {
    return null;
  }
}

/** 서버 관리 권한(또는 관리자)이 있는지. */
export function canManageGuild(interaction) {
  const perms = interaction && interaction.memberPermissions;
  if (!perms || typeof perms.has !== "function") return false;
  try {
    return Boolean(perms.has("ManageGuild") || perms.has("Administrator"));
  } catch (e) {
    return false;
  }
}

/** 멤버 옵션 값 -> "all" 또는 id 배열(못 찾은 이름은 빼고). */
export function parseMemberValue(value) {
  const raw = String(value == null ? "" : value).trim();
  if (!raw || /^(all|전체|전체멤버|전체\s*멤버)$/i.test(raw)) return "all";
  const ids = [];
  for (const part of raw.split(",")) {
    const member = findMember(part.trim());
    if (member && !ids.includes(member.id)) ids.push(member.id);
  }
  return ids;
}

/**
 * 멤버 입력 자동완성 — 쉼표로 이어 적을 수 있게 앞부분은 그대로 붙여 돌려준다.
 * @returns {Array<{name: string, value: string}>}
 */
export function memberSuggestions(input) {
  const raw = String(input == null ? "" : input);
  const parts = raw.split(",");
  const typing = (parts.pop() || "").trim();
  const prefix = parts.length ? `${parts.join(",").trim()}, ` : "";
  const needle = typing.replace(/\s+/g, "").toLowerCase();

  const out = [];
  if (!needle) out.push({ name: "전체 멤버", value: "all" });
  for (const member of MEMBERS) {
    const flat = member.name.replace(/\s+/g, "").toLowerCase();
    if (needle && !flat.includes(needle) && !member.id.includes(needle)) continue;
    out.push({ name: `${prefix}${member.name}`, value: `${prefix}${member.name}` });
    if (out.length >= 25) break;
  }
  return out;
}

/** 구독 멤버를 사람이 읽는 문구로. */
export function memberNamesText(guild) {
  if (!guild) return "고른 멤버 없음";
  if (guild.members === "all") return "전체 멤버";
  const names = MEMBERS.filter((m) => Array.isArray(guild.members) && guild.members.includes(m.id)).map((m) => m.name);
  return names.join(", ") || "고른 멤버 없음";
}

/** 설정 결과 문구. */
export function describeSettings(guild) {
  if (!guild) return "이 서버에는 아직 설정이 없어요. `/하이라이트 설정`으로 정해 주세요.";
  return [
    `**하이라이트 설정**`,
    `· 보낼 채널 · <#${guild.channelId}>`,
    `· 멤버 · ${memberNamesText(guild)}`,
    `· 알림 · ${MODE_LABEL[guild.mode] || MODE_LABEL[MODE_DEFAULT]}`,
    `· 민감도 · ${sensitivityLabel(guild.sensitivity)}`,
    `· 멘션 · ${describeMention(guild)}`,
    `· 방해금지 · ${describeQuiet(guild)}`,
  ].join("\n");
}

/** `/하이라이트 내설정` — 이 서버의 현재 설정 한 장. */
export function buildSettingsEmbed({ guild = null, announcement = null } = {}) {
  const fields = [];
  if (guild) {
    fields.push({ name: "📢 알림 채널", value: `<#${guild.channelId}>`, inline: true });
    fields.push({ name: "👥 구독 멤버", value: memberNamesText(guild), inline: true });
    fields.push({ name: "🔔 알림 방식", value: MODE_LABEL[guild.mode] || MODE_LABEL[MODE_DEFAULT], inline: true });
    fields.push({ name: "🔥 민감도", value: sensitivityLabel(guild.sensitivity), inline: true });
    fields.push({ name: "📣 멘션", value: describeMention(guild), inline: true });
    fields.push({ name: "🌙 방해금지", value: describeQuiet(guild), inline: true });
  } else {
    fields.push({ name: "하이라이트", value: "설정 없음 — `/하이라이트 설정`으로 정해 주세요.", inline: false });
  }
  let notice = "아직 설정 안 함 — `/봇 공지받기`로 정할 수 있어요.";
  if (announcement) {
    if (announcement.enabled === false) {
      notice = "받지 않기";
    } else {
      const mention = normalizeMentionType(announcement.mention);
      notice =
        `받기 · <#${announcement.channelId}>` +
        (mention !== MENTION_DEFAULT ? ` · 멘션 ${describeMention(announcement)}` : "");
    }
  }
  fields.push({ name: "📨 봇 공지 받기", value: notice, inline: false });
  return {
    title: "⚙️ 이 서버 설정",
    color: 0xa9e5ff,
    fields,
    footer: { text: "스텔노트 클립봇 · 비공식 팬 도구" },
  };
}

/** 지금 상태 문구. */
export function describeStatus({ collector, store, now = Date.now() }) {
  const stats = store.stats();
  const status = collector ? collector.status() : { members: [], live: [], lastPollAt: 0 };
  const live = status.live || [];
  const lines = [
    "**스텔노트 클립봇 상태**",
    `· 감시 인원 · ${status.members.length}명`,
    `· 방송 중 · ${live.length}명${live.length ? ` (${live.map((m) => m.name).join(", ")})` : ""}`,
    `· 마지막 확인 · ${status.lastPollAt ? kstDateTime(status.lastPollAt) : "아직"}`,
    `· 저장된 방송 · ${stats.sessions}개 · 하이라이트 있는 방송 ${stats.withVideo}개`,
    `· 실시간 알림 · ${Number(stats.realtime) || 0}회`,
    `· 이 서버 설정 · ${store.guilds().length ? "켜짐" : "없음"}`,
  ];
  if (status.lastPollError) lines.push(`· 최근 오류 · ${oneLine(status.lastPollError, 120)}`);
  return lines.join("\n");
}

/** 다시보기 주소와 하이라이트 시점이 모두 있는 방송인지. */
export function hasHighlight(session) {
  return Boolean(session && session.videoNo && session.peaks && session.peaks.length);
}

/** 화력순 정렬 값 — 모르는 값은 최신순. */
export function normalizeSort(value) {
  return value === "fire" ? "fire" : "latest";
}

/** 화력순 정렬 — 세션 내 최고 화력 배수·분당 채팅 내림차순. */
export function sortByFire(sessions) {
  return (sessions || []).filter(Boolean).slice().sort((a, b) => {
    const pa = bestPeak(a) || {};
    const pb = bestPeak(b) || {};
    return (
      (Number(pb.ratio) || 0) - (Number(pa.ratio) || 0) ||
      (Number(pb.perMin) || 0) - (Number(pa.perMin) || 0) ||
      (Number(b.openAt) || 0) - (Number(a.openAt) || 0)
    );
  });
}

/**
 * `/하이라이트 보기` 가 보여 줄 방송 목록 — 하이라이트가 있는 방송만, 정렬해서, limit 개까지.
 * @returns {Array<{session:object, peak:object, member:object|null}>}
 */
export function pickHighlights(sessions, { memberId = "", limit = 10, sort = "latest" } = {}) {
  const rows = (sessions || []).filter(hasHighlight);
  const order = normalizeSort(sort);
  const ordered = order === "fire" ? sortByFire(rows) : rows;
  const count = Math.max(1, Number(limit) || 10);
  return ordered.slice(0, count).map((session) => {
    const peak = (order === "fire" ? bestPeak(session) : session.peaks[0]) || session.peaks[0];
    return { session, peak, member: findMember(session.memberId) };
  });
}

/** 목록에 보인 방송마다 그 시점으로 가는 링크 버튼 한 줄씩(줄당 5개까지). */
export function highlightButtonRows(entries) {
  return packLinkRows(
    (entries || []).map((entry) => {
      const session = entry && entry.session;
      const peak = entry && entry.peak;
      const name = (entry && entry.member && entry.member.name) || (session && session.memberName) || "방송";
      return {
        url: session && session.videoNo ? videoUrl(session.videoNo, peak ? peak.offsetSec : 0) : "",
        label: `🎬 ${name} ${stamp(peak ? peak.offsetSec : 0)}`,
      };
    })
  );
}

/** 최근 하이라이트 목록 문구(기본 10개, limit 으로 조절). */
export function describeRecent(sessions, { memberId = "", limit = 10, sort = "latest" } = {}) {
  const picked = pickHighlights(sessions, { memberId, limit, sort });
  if (!picked.length) {
    return memberId
      ? `${findMember(memberId)?.name || "그 멤버"}의 하이라이트가 아직 없어요.`
      : "아직 저장된 하이라이트가 없어요. 방송이 끝나고 다시보기가 올라오면 채워져요.";
  }
  return picked
    .map(({ session, peak, member }) => {
      const badge = clipTagBadge(session.title || "");
      return `**${member ? member.name : session.memberName}** · ${badge ? `${badge} · ` : ""}${oneLine(session.title || "방송", 60)} · [${stamp(
        peak.offsetSec
      )}](${videoUrl(session.videoNo, peak.offsetSec)}) · ${peak.reason}`;
    })
    .join("\n");
}

/** `/봇 공지받기` — 봇 공지 수신과 ping 대상을 정한다. */
async function handleAnnounceCommand({ interaction, store, log = () => {} }) {
  const guildId = interaction.guildId;
  if (!guildId) return interaction.reply({ content: "서버 안에서만 쓸 수 있어요.", ephemeral: true });
  if (!canManageGuild(interaction)) {
    return interaction.reply({ content: "서버 관리 권한이 있는 사람만 바꿀 수 있어요.", ephemeral: true });
  }
  const receive = optString(interaction, "알림");
  if (receive !== "on" && receive !== "off") {
    return interaction.reply({ content: "`알림`은 **받기** 또는 **받지 않기** 중에서 골라 주세요.", ephemeral: true });
  }
  const guildName = guildNameOf(interaction);
  const previous = typeof store.announcement === "function" ? store.announcement(guildId) : null;

  if (receive === "off") {
    if (typeof store.setAnnouncement === "function") store.setAnnouncement(guildId, { enabled: false, guildName });
    log(`[clip] 봇 공지 받기 끄기 — 길드 ${guildId}`);
    recordEvent(store, {
      type: "notice_off",
      guildId,
      guildName: guildName || (previous && previous.guildName) || "",
      actor: actorNameOf(interaction.user),
      detail: "봇 공지 받기 끄기",
      log,
    });
    return interaction.reply({
      content: "이 서버로 오는 봇 공지를 더 이상 받지 않아요. 다시 받으려면 `/봇 공지받기 알림:받기`를 눌러 주세요.",
      ephemeral: true,
    });
  }

  const channelOpt = optChannel(interaction, "채널");
  const channelId =
    cleanId(channelOpt && channelOpt.id) || cleanId(interaction.channelId) || cleanId(interaction.channel && interaction.channel.id);
  if (!channelId) return interaction.reply({ content: "공지를 받을 `채널`을 골라 주세요.", ephemeral: true });
  if (channelOpt && channelOpt.type != null && ![0, 5].includes(Number(channelOpt.type))) {
    return interaction.reply({ content: "일반 텍스트 채널이나 공지 채널만 고를 수 있어요.", ephemeral: true });
  }

  const mentionOpt = optString(interaction, "멘션");
  const roleOpt = optRole(interaction, "역할");
  const roleId = cleanId(roleOpt && roleOpt.id);
  let mentionType;
  if (mentionOpt != null && mentionOpt !== "") mentionType = normalizeMentionType(mentionOpt);
  else if (roleId) mentionType = "role";
  else mentionType = previous && previous.mention ? normalizeMentionType(previous.mention) : MENTION_DEFAULT;
  let mentionRoleId = "";
  if (mentionType === "role") {
    mentionRoleId = roleId || (previous && previous.mentionRoleId) || "";
    if (!mentionRoleId) {
      return interaction.reply({
        content: "`멘션: 원하는 역할` 을 고르면 ping 할 `역할` 도 함께 골라 주세요.",
        ephemeral: true,
      });
    }
  }
  const mentionOwnerId =
    mentionType === "owner"
      ? cleanId(interaction.guild && interaction.guild.ownerId) || (previous && previous.mentionOwnerId) || ""
      : "";
  // `/서버현황` 이 다른 서버에서 역할 이름으로 보여 줄 수 있게 함께 저장한다.
  const mentionRoleName = mentionType === "role" ? roleNameText((roleOpt && roleOpt.name) || (previous && previous.mentionRoleName) || "") : "";

  const saved =
    typeof store.setAnnouncement === "function"
      ? store.setAnnouncement(guildId, {
          enabled: true,
          channelId,
          mention: mentionType,
          mentionRoleId,
          mentionRoleName,
          mentionOwnerId,
          guildName,
        })
      : null;
  if (!saved) {
    return interaction.reply({ content: "공지 설정을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.", ephemeral: true });
  }
  const channelName = (channelOpt && channelOpt.name) || (interaction.channel && interaction.channel.name) || "";
  log(`[clip] 봇 공지 받기 — 길드 ${guildId} · ${saved.channelId} · ${saved.mention}`);
  recordEvent(store, {
    type: "notice_on",
    guildId,
    guildName: guildName || saved.guildName || "",
    actor: actorNameOf(interaction.user),
    detail: `봇 공지 받기${channelName ? ` · #${channelName}` : ""}`,
    log,
  });
  const mentionLine = saved.mention !== MENTION_DEFAULT ? `\n· 멘션 · ${describeMention(saved)}` : "";
  return interaction.reply({
    content: `**봇 공지 받기 설정**\n· 채널 · <#${saved.channelId}>${mentionLine}\n\n이제 봇 공지가 이 채널로 와요.`,
    ephemeral: true,
  });
}

/** 상호작용 하나를 처리한다. */
export async function handleCommand({ interaction, store, collector, log = () => {} }) {
  const commandName = interaction.commandName || "하이라이트";
  if (commandName === "봇") {
    const sub = interaction.options.getSubcommand();
    if (sub === "공지받기") return handleAnnounceCommand({ interaction, store, log });
    return interaction.reply({ content: "무슨 명령인지 못 알아봤어요.", ephemeral: true });
  }
  const sub = interaction.options.getSubcommand();
  const guildId = interaction.guildId;

  if (sub === "설정") {
    if (!canManageGuild(interaction)) {
      return interaction.reply({ content: "서버 관리 권한이 있는 사람만 바꿀 수 있어요.", ephemeral: true });
    }
    const channel = optChannel(interaction, "채널");
    const members = parseMemberValue(optString(interaction, "멤버") || "");
    if (members !== "all" && !members.length) {
      return interaction.reply({
        content: `멤버 이름을 찾지 못했어요. 목록에서 고르거나 \`전체\`라고 적어 주세요.\n예: 아라하시 타비, 아카네 리제`,
        ephemeral: true,
      });
    }
    const prev = typeof store.guild === "function" ? store.guild(guildId) || {} : {};
    const mode = optString(interaction, "알림") || MODE_DEFAULT;
    const sensOpt = optString(interaction, "민감도");
    const sensitivity = sensOpt ? normalizeSensitivity(sensOpt) : normalizeSensitivity(prev.sensitivity);

    const mentionOpt = optString(interaction, "멘션");
    const roleOpt = optRole(interaction, "역할");
    const roleId = cleanId(roleOpt && roleOpt.id);
    let mention = mentionOpt ? normalizeMentionType(mentionOpt) : normalizeMentionType(prev.mention);
    if ((mentionOpt == null || mentionOpt === "") && roleId) mention = "role";
    let mentionRoleId = "";
    if (mention === "role") {
      mentionRoleId = roleId || prev.mentionRoleId || "";
      if (!mentionRoleId) {
        return interaction.reply({
          content: "`멘션: 원하는 역할` 을 고르면 ping 할 `역할` 도 함께 골라 주세요.",
          ephemeral: true,
        });
      }
    }
    const mentionOwnerId =
      mention === "owner"
        ? cleanId(interaction.guild && interaction.guild.ownerId) || prev.mentionOwnerId || ""
        : "";
    // `/서버현황` 이 다른 서버에서 역할 이름으로 보여 줄 수 있게 함께 저장한다.
    const mentionRoleName = mention === "role" ? roleNameText((roleOpt && roleOpt.name) || prev.mentionRoleName || "") : "";

    const guildName = guildNameOf(interaction);
    const saved = store.setGuild(guildId, {
      channelId: channel ? channel.id : "",
      members,
      mode,
      guildName,
      sensitivity,
      mention,
      mentionRoleId,
      mentionRoleName,
      mentionOwnerId,
      quietStart: prev.quietStart == null ? QUIET_OFF : prev.quietStart,
      quietEnd: prev.quietEnd == null ? QUIET_OFF : prev.quietEnd,
    });
    if (!saved) {
      return interaction.reply({ content: "채널을 찾지 못했어요. 다시 한 번 골라 주세요.", ephemeral: true });
    }
    log(
      `[clip] 설정 저장 — 길드 ${guildId} · ${saved.channelId} · ${JSON.stringify(saved.members)} · ${saved.mode} · ${saved.sensitivity} · ${saved.mention}`
    );
    // /서버현황 2페이지 기록 — 어느 서버에서 누가 하이라이트 알림을 걸었는지.
    const memberText = saved.members === "all" ? "전체 멤버" : `${saved.members.length}명`;
    const modeText = MODE_LABEL[saved.mode] || MODE_LABEL[MODE_DEFAULT];
    const sensText = saved.sensitivity !== SENSITIVITY_DEFAULT ? ` · ${sensitivityLabel(saved.sensitivity)}` : "";
    recordEvent(store, {
      type: "notice_on",
      guildId,
      guildName: guildName || (saved && saved.guildName) || "",
      actor: actorNameOf(interaction.user),
      detail: `하이라이트 알림 · ${memberText} · ${modeText}${sensText}`,
      log,
    });
    const tail = modeSendsRealtime(saved.mode)
      ? "이제 생방 중 채팅이 터지면 바로 알려드릴게요."
      : "이제 방송이 끝나면 알려드릴게요.";
    return interaction.reply({ content: `${describeSettings(saved)}\n\n${tail}`, ephemeral: true });
  }

  if (sub === "보기") {
    const value = optString(interaction, "멤버") || "";
    const memberId = value && value !== "all" ? parseMemberValue(value) : "";
    const limit = optInteger(interaction, "개수") || 5;
    const sort = normalizeSort(optString(interaction, "정렬"));
    const one = Array.isArray(memberId) ? memberId[0] : "";
    // 넉넉히 가져와서 하이라이트가 있는 방송만 골라 limit 개까지만 보여 준다.
    const sessions = store.recent({ memberId: one, limit: HIGHLIGHT_SCAN });
    const picked = pickHighlights(sessions, { memberId: one, limit, sort });
    const reply = { content: describeRecent(sessions, { memberId: one, limit, sort }), ephemeral: true };
    // 방송마다 그 시점으로 바로 가는 [🎬 …] 링크 버튼(한 줄 5개, 최대 5줄).
    const rows = highlightButtonRows(picked);
    if (rows.length) reply.components = rows;
    return interaction.reply(reply);
  }

  if (sub === "상태") {
    return interaction.reply({
      content: describeStatus({ collector, store }),
      ephemeral: true,
    });
  }

  if (sub === "내설정") {
    const guild = typeof store.guild === "function" ? store.guild(guildId) : null;
    const announcement = typeof store.announcement === "function" ? store.announcement(guildId) : null;
    if (!guild && !announcement) {
      return interaction.reply({
        content: "이 서버에는 아직 설정이 없어요. `/하이라이트 설정`으로 알림 채널과 멤버를 정해 주세요.",
        ephemeral: true,
      });
    }
    return interaction.reply({
      embeds: [buildSettingsEmbed({ guild, announcement })],
      ephemeral: true,
    });
  }

  if (sub === "방해금지") {
    if (!canManageGuild(interaction)) {
      return interaction.reply({ content: "서버 관리 권한이 있는 사람만 바꿀 수 있어요.", ephemeral: true });
    }
    const guild = typeof store.guild === "function" ? store.guild(guildId) : null;
    if (!guild) {
      return interaction.reply({
        content: "이 서버에는 아직 하이라이트 설정이 없어요. `/하이라이트 설정`을 먼저 해 주세요.",
        ephemeral: true,
      });
    }
    const base = {
      channelId: guild.channelId,
      members: guild.members,
      mode: guild.mode,
      guildName: guild.guildName,
      sensitivity: guild.sensitivity,
      mention: guild.mention,
      mentionRoleId: guild.mentionRoleId,
      mentionRoleName: guild.mentionRoleName,
      mentionOwnerId: guild.mentionOwnerId,
    };
    const off = optBoolean(interaction, "끄기");
    if (off === true) {
      const saved = store.setGuild(guildId, { ...base, quietStart: QUIET_OFF, quietEnd: QUIET_OFF });
      log(`[clip] 방해금지 끄기 — 길드 ${guildId}`);
      return interaction.reply({
        content: saved
          ? "🌙 방해금지 시간대를 껐어요. 이제 실시간 알림을 시간과 상관없이 보내요."
          : "방해금지를 끄지 못했어요. 잠시 뒤 다시 시도해 주세요.",
        ephemeral: true,
      });
    }
    const start = optInteger(interaction, "시작");
    const end = optInteger(interaction, "종료");
    if (start == null || end == null) {
      return interaction.reply({
        content: "`시작`과 `종료` 시각을 0~23 사이 숫자로 함께 정해 주세요.\n예: `/하이라이트 방해금지 시작:1 종료:7` · 끌 때는 `끄기:true`",
        ephemeral: true,
      });
    }
    const quiet = normalizeQuietHours(start, end);
    if (!quiet) {
      return interaction.reply({
        content: "시작과 종료 시각이 같으면 방해금지를 정할 수 없어요. 서로 다른 시각을 골라 주세요.",
        ephemeral: true,
      });
    }
    const saved = store.setGuild(guildId, { ...base, quietStart: quiet.start, quietEnd: quiet.end });
    if (!saved) {
      return interaction.reply({ content: "방해금지를 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.", ephemeral: true });
    }
    log(`[clip] 방해금지 설정 — 길드 ${guildId} · ${quiet.start}~${quiet.end}`);
    return interaction.reply({
      content: `🌙 방해금지 시간대를 **${describeQuiet(saved)}** 로 정했어요.\n이 시간에는 이 서버로 가는 실시간 알림만 조용히 건너뛰고, 방종 요약은 그대로 보내요.`,
      ephemeral: true,
    });
  }

  if (sub === "끄기") {
    if (!canManageGuild(interaction)) {
      return interaction.reply({ content: "서버 관리 권한이 있는 사람만 바꿀 수 있어요.", ephemeral: true });
    }
    const before = typeof store.guild === "function" ? store.guild(guildId) : null;
    const removed = store.removeGuild(guildId);
    // 콘솔에 남긴다 — 서버목록에서 사라진 설정이 "누가 껐는지"를 나중에 되짚을 수 있게.
    const who = interaction.user?.tag || interaction.user?.id || "unknown";
    log(`[clip] 설정 해제 — 길드 ${guildId} · ${who}${removed ? "" : " (켜 둔 설정 없음)"}`);
    if (removed) {
      // /서버현황 2페이지 기록 — 하이라이트 알림을 껐습니다.
      recordEvent(store, {
        type: "notice_off",
        guildId,
        guildName: guildNameOf(interaction, before && before.guildName ? before.guildName : ""),
        actor: actorNameOf(interaction.user),
        detail: "하이라이트 알림 끄기",
        log,
      });
    }
    return interaction.reply({
      content: removed ? "이 서버의 하이라이트 알림을 껐어요." : "이 서버에는 켜 둔 알림이 없어요.",
      ephemeral: true,
    });
  }

  return interaction.reply({ content: "무슨 명령인지 못 알아봤어요.", ephemeral: true });
}
