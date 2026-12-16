// 슬래시 커맨드 정의와 응답 문구.
//
//   /하이라이트 설정  채널·멤버(전체 또는 골라서)·알림 방식
//   /하이라이트 보기  최근 하이라이트
//   /하이라이트 상태  지금 무엇을 감시하는지
//   /하이라이트 끄기  이 서버 구독 해제
//   /대시보드        수집기·치지직 연결·메모리·가동 시간 한 장
//   /제보             버그·건의·문의를 운영자에게

import { MEMBERS, findMember } from "./members.js";
import { REPORT_BODY_MAX, REPORT_BODY_MIN, REPORT_CHOICES } from "./report.js";
import { videoUrl } from "./chzzk.js";
import { MODE_CHOICES, MODE_DEFAULT, MODE_LABEL, modeSendsRealtime } from "./modes.js";
import { kstDateTime, stamp, oneLine } from "./util.js";
import { recordEvent, actorNameOf, guildNameOf } from "./events.js";

// `/하이라이트 보기` 가 훑을 최근 세션 수. 저장된 방송이 이보다 많아도 하이라이트가 있는
// 방송은 사실상 여기 안에 들어온다(한 번에 500개를 넘게 쌓이지 않는다).
const HIGHLIGHT_SCAN = 500;

export const MEMBER_CHOICES = [
  { name: "전체 멤버", value: "all" },
  ...MEMBERS.map((m) => ({ name: m.name, value: m.id })),
];

export { MODE_CHOICES, MODE_LABEL };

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
          ],
        },
        { type: 1, name: "상태", description: "지금 감시 중인 방송을 봐요" },
        { type: 1, name: "끄기", description: "이 서버에서 하이라이트 알림을 끄어요" },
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

/** 설정 결과 문구. */
export function describeSettings(guild) {
  if (!guild) return "이 서버에는 아직 설정이 없어요. `/하이라이트 설정`으로 정해 주세요.";
  const names =
    guild.members === "all"
      ? "전체 멤버"
      : MEMBERS.filter((m) => guild.members.includes(m.id))
          .map((m) => m.name)
          .join(", ") || "고른 멤버 없음";
  return [
    `**하이라이트 설정**`,
    `· 보낼 채널 · <#${guild.channelId}>`,
    `· 멤버 · ${names}`,
    `· 알림 · ${MODE_LABEL[guild.mode] || MODE_LABEL[MODE_DEFAULT]}`,
  ].join("\n");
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

/** 최근 하이라이트 목록 문구(기본 10개, limit 으로 조절). */
export function describeRecent(sessions, { memberId = "", limit = 10 } = {}) {
  // 자르기 전에 하이라이트가 있는 방송만 남긴다 — 진행 중이라 videoNo 가 없는 방송이
  // 앞을 차지해도 뒤에 있는 하이라이트가 목록에서 밀려나지 않게.
  const rows = (sessions || []).filter(hasHighlight);
  if (!rows.length) {
    return memberId
      ? `${findMember(memberId)?.name || "그 멤버"}의 하이라이트가 아직 없어요.`
      : "아직 저장된 하이라이트가 없어요. 방송이 끝나고 다시보기가 올라오면 채워져요.";
  }
  const count = Math.max(1, Number(limit) || 10);
  return rows
    .slice(0, count)
    .map((s) => {
      const peak = s.peaks[0];
      const member = findMember(s.memberId);
      return `**${member ? member.name : s.memberName}** · ${oneLine(s.title || "방송", 60)} · [${stamp(
        peak.offsetSec
      )}](${videoUrl(s.videoNo, peak.offsetSec)}) · ${peak.reason}`;
    })
    .join("\n");
}

/** 상호작용 하나를 처리한다. */
export async function handleCommand({ interaction, store, collector, log = () => {} }) {
  const sub = interaction.options.getSubcommand();
  const guildId = interaction.guildId;

  if (sub === "설정") {
    const allowed = interaction.memberPermissions && interaction.memberPermissions.has("ManageGuild");
    if (!allowed) {
      return interaction.reply({ content: "서버 관리 권한이 있는 사람만 바꿀 수 있어요.", ephemeral: true });
    }
    const channel = interaction.options.getChannel("채널");
    const members = parseMemberValue(interaction.options.getString("멤버"));
    if (members !== "all" && !members.length) {
      return interaction.reply({
        content: `멤버 이름을 찾지 못했어요. 목록에서 고르거나 \`전체\`라고 적어 주세요.\n예: 아라하시 타비, 아카네 리제`,
        ephemeral: true,
      });
    }
    const mode = interaction.options.getString("알림") || MODE_DEFAULT;
    const guildName = guildNameOf(interaction);
    const saved = store.setGuild(guildId, { channelId: channel ? channel.id : "", members, mode, guildName });
    if (!saved) {
      return interaction.reply({ content: "채널을 찾지 못했어요. 다시 한 번 골라 주세요.", ephemeral: true });
    }
    log(`[clip] 설정 저장 — 길드 ${guildId} · ${saved.channelId} · ${JSON.stringify(saved.members)} · ${saved.mode}`);
    // /서버현황 2페이지 기록 — 어느 서버에서 누가 하이라이트 알림을 걸었는지.
    const memberText = saved.members === "all" ? "전체 멤버" : `${saved.members.length}명`;
    const modeText = MODE_LABEL[saved.mode] || MODE_LABEL[MODE_DEFAULT];
    recordEvent(store, {
      type: "notice_on",
      guildId,
      guildName: guildName || (saved && saved.guildName) || "",
      actor: actorNameOf(interaction.user),
      detail: `하이라이트 알림 · ${memberText} · ${modeText}`,
      log,
    });
    const tail = modeSendsRealtime(saved.mode)
      ? "이제 생방 중 채팅이 터지면 바로 알려드릴게요."
      : "이제 방송이 끝나면 알려드릴게요.";
    return interaction.reply({ content: `${describeSettings(saved)}\n\n${tail}`, ephemeral: true });
  }

  if (sub === "보기") {
    const value = interaction.options.getString("멤버") || "";
    const memberId = value && value !== "all" ? parseMemberValue(value) : "";
    const limit = interaction.options.getInteger("개수") || 5;
    const one = Array.isArray(memberId) ? memberId[0] : "";
    // 넉넉히 가져와서 하이라이트가 있는 방송만 골라 limit 개까지만 보여 준다.
    const sessions = store.recent({ memberId: one, limit: HIGHLIGHT_SCAN });
    return interaction.reply({
      content: describeRecent(sessions, { memberId: one, limit }),
      ephemeral: true,
    });
  }

  if (sub === "상태") {
    return interaction.reply({
      content: describeStatus({ collector, store }),
      ephemeral: true,
    });
  }

  if (sub === "끄기") {
    const allowed = interaction.memberPermissions && interaction.memberPermissions.has("ManageGuild");
    if (!allowed) {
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
