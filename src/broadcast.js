// 공지 보내기 — POST /broadcast 로 받아 구독 설정된 모든 서버의 알림 채널에 임베드 하나를 보낸다.
//
//   인증  Authorization: Bearer <BROADCAST_SECRET>  또는  x-broadcast-secret: <BROADCAST_SECRET>
//         환경변수 BROADCAST_SECRET 이 비어 있으면 기능 자체가 꺼진 것으로 본다(broadcast_disabled).
//   본문  { title, content, dryRun }
//   동작  data/settings.json 의 구독 서버를 모아, dryRun 이면 세기만 하고
//         실제 발송이면 디스코드 클라이언트로 한 채널씩 차례로 보낸다.
//         `/봇 공지받기` 설정이 있으면 그게 최우선이다 — 받지 않기는 빼고, 지정 채널·멘션을 따른다.
//
// 응답
//   dryRun  { ok: true, dryRun: true, total, guilds, channels: [{ guildId, channelId, ... }] }
//   발송    { ok: true, dryRun: false, total, guilds, sent, failed, failures: [...] }
//
// 비밀값은 로그·화면에 남기지 않는다.

import crypto from "node:crypto";
import { resolveChannel } from "./notify.js";
import { kstDateTime, oneLine } from "./util.js";
import { mentionFor, applyMention, cleanId, normalizeMentionType } from "./mentions.js";

export const BROADCAST_CONTENT_MAX = 1900;
export const BROADCAST_TITLE_MAX = 100;
export const DEFAULT_BROADCAST_TITLE = "[안내] 자동클립 수집 봇 공지";
export const BROADCAST_COLOR = 0xa9e5ff;
export const BROADCAST_FOOTER = "스텔노트 자동클립 수집 봇 · 비공식 팬 도구";
/** 본문을 통째로 읽되 이만큼을 넘으면 거절한다. */
export const BROADCAST_BODY_MAX = 64 * 1024;

/** 헤더에서 시크릿을 꺼낸다. Authorization: Bearer … 를 먼저, 없으면 x-broadcast-secret. */
export function readBroadcastSecret(headers = {}) {
  const auth = String((headers && headers.authorization) || "").trim();
  if (auth) {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match) return match[1].trim();
  }
  return String((headers && headers["x-broadcast-secret"]) || "").trim();
}

/** 두 값이 같은지 — 길이가 달라도 시간 차이가 크게 나지 않게 본다. */
export function secretMatches(given, expected) {
  const a = Buffer.from(String(given || ""), "utf8");
  const b = Buffer.from(String(expected || ""), "utf8");
  if (!a.length || !b.length || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(a, b);
  } catch (e) {
    return false;
  }
}

/**
 * 구독 설정에서 실제로 보낼 채널 목록. 같은 채널이 두 번 들어가도 한 번만 센다.
 *  · `/봇 공지받기` 로 '받지 않기' 를 고른 서버는 구독 채널이 있어도 통째로 뺀다.
 *  · `/봇 공지받기` 로 '받기' + 채널을 정한 서버는 그 채널·멘션이 최우선이다.
 *  · `/봇 공지받기` 설정이 없는 서버는 하이라이트 구독 채널로 그대로 보낸다(멘션 없음).
 */
export function broadcastTargets(store) {
  const list = store && typeof store.guilds === "function" ? store.guilds() : [];
  const announcementOf =
    store && typeof store.announcement === "function" ? (id) => store.announcement(id) : () => null;
  const allAnnouncements =
    store && typeof store.announcements === "function" ? store.announcements() || [] : [];
  const seenChannels = new Set();
  const guildIds = new Set();
  const targets = [];

  const add = (guildId, channelId, ann) => {
    const id = String(guildId || "");
    const channel = String(channelId || "");
    if (id) guildIds.add(id);
    if (!channel || seenChannels.has(channel)) return;
    seenChannels.add(channel);
    targets.push({
      guildId: id,
      channelId: channel,
      mention: ann ? ann.mention : "none",
      mentionRoleId: ann ? ann.mentionRoleId || "" : "",
      mentionOwnerId: ann ? ann.mentionOwnerId || "" : "",
    });
  };

  for (const guild of list) {
    const guildId = String((guild && guild.id) || "");
    const ann = announcementOf(guildId);
    if (ann && ann.enabled === false) continue; // 받지 않기
    if (ann && ann.enabled && ann.channelId) {
      add(guildId, ann.channelId, ann);
      continue;
    }
    add(guildId, guild && guild.channelId, null);
  }
  // 하이라이트 구독 없이 `/봇 공지받기` 만 켜 둔 서버도 공지를 받는다.
  for (const ann of allAnnouncements) {
    if (!ann || ann.enabled !== true || !ann.channelId) continue;
    if (guildIds.has(String(ann.guildId))) continue;
    add(ann.guildId, ann.channelId, ann);
  }
  return { targets, guilds: guildIds.size };
}

/** 멘션 설정 한 줄을 `/서버현황` 이 읽기 좋은 모양으로 — 종류·역할 id·역할 이름. */
function mentionShape(row) {
  const mention = normalizeMentionType(row && row.mention);
  return {
    mention,
    mentionRoleId: mention === "role" ? cleanId(row && row.mentionRoleId) : "",
    mentionRoleName: mention === "role" ? String((row && row.mentionRoleName) || "").slice(0, 100) : "",
  };
}

/**
 * `/서버현황` 이 서버별 멘션 설정을 보여 줄 수 있게 저장소 설정을 서버마다 요약합니다.
 *   highlight 하이라이트 알림 멘션(설정한 서버만)
 *   announce  `/봇 공지받기` 설정 — enabled=false 면 '받지 않음'(null 이면 한 번도 안 정한 서버)
 * @returns {Object<string, {highlight: object|null, announce: object|null}>}
 */
export function guildMentionOverview(store) {
  const out = {};
  const ensure = (guildId) => {
    const id = cleanId(guildId);
    if (!id) return null;
    if (!out[id]) out[id] = { highlight: null, announce: null };
    return out[id];
  };
  const guilds = store && typeof store.guilds === "function" ? store.guilds() || [] : [];
  for (const guild of guilds) {
    const row = ensure(guild && guild.id);
    if (!row) continue;
    row.highlight = mentionShape(guild);
  }
  const announcements = store && typeof store.announcements === "function" ? store.announcements() || [] : [];
  for (const ann of announcements) {
    const row = ensure(ann && ann.guildId);
    if (!row) continue;
    row.announce = { enabled: ann.enabled !== false, ...mentionShape(ann) };
  }
  return out;
}

/** 공지 본문 -> 임베드. 어느 봇이 보냈는지 꼬리말에 남긴다. */
export function buildBroadcastEmbed({ title = "", content = "", now = Date.now() } = {}) {
  return {
    title: oneLine(title, BROADCAST_TITLE_MAX) || DEFAULT_BROADCAST_TITLE,
    color: BROADCAST_COLOR,
    description: String(content || "").slice(0, BROADCAST_CONTENT_MAX),
    footer: { text: `${BROADCAST_FOOTER} · ${kstDateTime(now)} KST` },
  };
}

/**
 * 공지를 보낸다. dryRun 이면 세기만 한다.
 * @returns {Promise<object>} 응답 본문
 */
export async function runBroadcast({
  client,
  store,
  title = "",
  content = "",
  dryRun = false,
  now = Date.now(),
  log = () => {},
  resolve = resolveChannel,
} = {}) {
  const text = String(content || "");
  if (!text.trim()) return { status: 400, body: { ok: false, error: "content_required" } };

  const { targets, guilds } = broadcastTargets(store);
  const cleanTitle = oneLine(title, BROADCAST_TITLE_MAX) || DEFAULT_BROADCAST_TITLE;

  if (dryRun === true) {
    return {
      status: 200,
      body: {
        ok: true,
        dryRun: true,
        total: targets.length,
        guilds,
        channels: targets,
        // /서버현황 이 서버별 멘션 설정을 보여 줄 수 있게 함께 돌려준다.
        guildMentions: guildMentionOverview(store),
        title: cleanTitle,
      },
    };
  }

  if (!client || typeof client.isReady !== "function" || !client.isReady()) {
    // 보낼 곳은 세었지만 디스코드에 붙어 있지 않아 아무 데도 못 보냈다.
    return {
      status: 503,
      body: { ok: false, error: "discord_not_ready", total: targets.length, guilds },
    };
  }

  const embed = buildBroadcastEmbed({ title: cleanTitle, content: text, now });
  const failures = [];
  let sent = 0;
  for (const target of targets) {
    const channel = await resolve(client, target.channelId);
    if (!channel) {
      failures.push({ ...target, error: "channel_not_found" });
      log(`[broadcast] 채널(${target.channelId})을 찾지 못했어요`);
      continue;
    }
    const ownerId =
      cleanId(channel.guild && channel.guild.ownerId) || cleanId(target.mentionOwnerId) || "";
    const mention = mentionFor(target, { ownerId });
    const payload = applyMention({ embeds: [embed] }, mention);
    try {
      await channel.send(payload);
      sent += 1;
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      failures.push({ ...target, error: oneLine(message, 200) });
      log(`[broadcast] 채널(${target.channelId}) 전송 실패 — ${message}`);
    }
  }

  return {
    status: 200,
    body: { ok: true, dryRun: false, total: targets.length, guilds, sent, failed: failures.length, failures },
  };
}
