// 디스코드로 보내는 메시지 만들기·보내기.
//
//   · 방송이 끝나고 다시보기가 붙으면 그 방송의 피크 TOP 5를 시점 링크로 보낸다.
//   · 아침 요약은 어제 방송을 멤버별로 묶어 한 번에 보낸다.
//   · 구독 설정이 없는 서버, 고르지 않은 멤버, 이미 보낸 세션은 건너뛴다(재시작해도 두 번 가지 않는다).

import { findMember, colorInt } from "./members.js";
import { videoUrl } from "./chzzk.js";
import { kstDate, kstDateTime, stamp, oneLine } from "./util.js";

const MAX_EMBEDS = 5;

export function guildWantsMember(guild, memberId) {
  if (!guild) return false;
  if (guild.members === "all") return true;
  return Array.isArray(guild.members) && guild.members.includes(memberId);
}

/** 방송 하나 -> 임베드 하나. 피크마다 그 시점으로 바로 가는 링크를 붙인다. */
export function buildHighlightEmbed(member, session, { top = 5 } = {}) {
  const peaks = (Array.isArray(session.peaks) ? session.peaks : []).slice(0, top);
  const lines = peaks.map(
    (peak, index) => `**${index + 1}.** [${stamp(peak.offsetSec)}](${videoUrl(session.videoNo, peak.offsetSec)}) · ${peak.reason}`
  );
  return {
    author: { name: `${member.name} · 하이라이트` },
    title: oneLine(session.title || "제목 없는 방송", 240),
    url: videoUrl(session.videoNo, peaks.length ? peaks[0].offsetSec : 0),
    color: colorInt(member.color),
    description: lines.join("\n") || "채팅이 크게 터진 구간을 찾지 못했어요.",
    footer: {
      text: `비공식 팬 도구 · ${kstDateTime(session.openAt)} 방송 · 채팅 ${Number(session.chat || 0).toLocaleString("ko-KR")}건`,
    },
  };
}

/** 방송 한 건 -> 알림 본문. */
export function buildSessionPayload(member, session, options = {}) {
  return { embeds: [buildHighlightEmbed(member, session, options)], allowed_mentions: { parse: [] } };
}

/** 아침 요약 — 어제 방송을 멤버별로 묶어 임베드 최대 5개. */
export function buildDigestPayload(sessions, { top = 3, date = "" } = {}) {
  const embeds = [];
  for (const session of sessions.slice(0, MAX_EMBEDS)) {
    const member = findMember(session.memberId);
    if (!member) continue;
    const peaks = (session.peaks || []).slice(0, top);
    const lines = peaks.map(
      (peak, index) =>
        `**${index + 1}.** [${stamp(peak.offsetSec)}](${videoUrl(session.videoNo, peak.offsetSec)}) · ${peak.reason}`
    );
    embeds.push({
      author: { name: `${member.name} · ${oneLine(session.title || "방송", 80)}` },
      title: `다시보기에서 바로 보기`,
      url: videoUrl(session.videoNo, peaks.length ? peaks[0].offsetSec : 0),
      color: colorInt(member.color),
      description: lines.join("\n") || "하이라이트 구간을 찾지 못했어요.",
      footer: { text: kstDateTime(session.openAt) },
    });
  }
  return {
    content: embeds.length ? `**${date || "어제"} 하이라이트** · ${sessions.length}개 방송` : "",
    embeds,
    allowed_mentions: { parse: [] },
  };
}

/** 채널 ID 로 채널 찾기(캐시에 없으면 한 번 조회). */
export async function resolveChannel(client, channelId) {
  if (!client || !channelId) return null;
  try {
    const cached = client.channels.cache.get(String(channelId));
    if (cached) return cached;
    return await client.channels.fetch(String(channelId));
  } catch (e) {
    return null;
  }
}

/**
 * 방송 하나를 구독한 서버들에 보낸다.
 * @returns {Promise<number>} 보낸 채널 수
 */
export async function notifySession({ client, store, session, top = 5, log = () => {} }) {
  if (!client || !session || !session.videoNo) return 0;
  const member = findMember(session.memberId);
  if (!member) return 0;

  const payload = buildSessionPayload(member, session, { top });
  let sent = 0;
  for (const guild of store.guilds()) {
    if (guild.mode === "morning") continue;
    if (!guildWantsMember(guild, member.id)) continue;
    if ((session.notified || {})[guild.id]) continue;
    const channel = await resolveChannel(client, guild.channelId);
    if (!channel) {
      log(`[clip] ${guild.id} 채널(${guild.channelId})을 찾지 못했어요`);
      continue;
    }
    try {
      await channel.send(payload);
      store.markNotified(session.id, guild.id);
      sent += 1;
    } catch (error) {
      log(`[clip] ${guild.id} 전송 실패 — ${error && error.message ? error.message : error}`);
    }
  }
  return sent;
}

/** 어제(KST) 하루 요약을 한 서버에 보낸다. */
export async function runDigestForGuild({ client, store, guild, now = Date.now(), top = 3, log = () => {} }) {
  const today = kstDate(now);
  const todayStart = Date.parse(`${today}T00:00:00+09:00`);
  const fromMs = todayStart - 24 * 60 * 60 * 1000;
  const targets = store
    .digestTargets(guild.id, { fromMs, toMs: todayStart })
    .filter((session) => guildWantsMember(guild, session.memberId));
  store.setDigestDate(guild.id, today);
  if (!targets.length) return 0;

  const channel = await resolveChannel(client, guild.channelId);
  if (!channel) {
    log(`[clip] ${guild.id} 채널(${guild.channelId})을 찾지 못했어요`);
    return 0;
  }
  const payload = buildDigestPayload(targets, { top, date: kstDate(fromMs) });
  try {
    await channel.send(payload);
    for (const session of targets) store.markDigested(session.id, guild.id);
    store.bumpCounter("digests", 1);
    return targets.length;
  } catch (error) {
    log(`[clip] ${guild.id} 아침 요약 실패 — ${error && error.message ? error.message : error}`);
    return 0;
  }
}
