// 공지 보내기 — POST /broadcast 로 받아 구독 설정된 모든 서버의 알림 채널에 임베드 하나를 보낸다.
//
//   인증  Authorization: Bearer <BROADCAST_SECRET>  또는  x-broadcast-secret: <BROADCAST_SECRET>
//         환경변수 BROADCAST_SECRET 이 비어 있으면 기능 자체가 꺼진 것으로 본다(broadcast_disabled).
//   본문  { title, content, dryRun }
//   동작  data/settings.json(guilds)에 채널이 걸린 서버를 모아, dryRun 이면 세기만 하고
//         실제 발송이면 디스코드 클라이언트로 한 채널씩 차례로 보낸다.
//
// 응답
//   dryRun  { ok: true, dryRun: true, total, guilds, channels: [{ guildId, channelId }] }
//   발송    { ok: true, dryRun: false, total, guilds, sent, failed, failures: [...] }
//
// 비밀값은 로그·화면에 남기지 않는다.

import crypto from "node:crypto";
import { resolveChannel } from "./notify.js";
import { kstDateTime, oneLine } from "./util.js";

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

/** 구독 설정에서 실제로 보낼 채널 목록. 같은 채널이 두 번 들어가도 한 번만 센다. */
export function broadcastTargets(store) {
  const list = store && typeof store.guilds === "function" ? store.guilds() : [];
  const seenChannels = new Set();
  const guildIds = new Set();
  const targets = [];
  for (const guild of list) {
    const channelId = String((guild && guild.channelId) || "");
    if (!channelId) continue;
    const guildId = String(guild.id || "");
    guildIds.add(guildId || channelId);
    if (seenChannels.has(channelId)) continue;
    seenChannels.add(channelId);
    targets.push({ guildId, channelId });
  }
  return { targets, guilds: guildIds.size };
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
    try {
      await channel.send({ embeds: [embed], allowed_mentions: { parse: [] } });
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
