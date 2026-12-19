// 디스코드로 보내는 메시지 만들기·보내기.
//
//   · 방송이 끝나고 다시보기가 붙으면 그 방송의 피크 TOP 5를 시점 링크로 보낸다.
//   · 생방 중 채팅이 터지면 그 자리에서 실시간 임베드 하나를 보낸다.
//   · 아침 요약은 어제 방송을 멤버별로 묶어 한 번에 보낸다.
//   · 구독 설정이 없는 서버, 고르지 않은 멤버, 이미 보낸 세션은 건너뛴다(재시작해도 두 번 가지 않는다).

import { findMember, colorInt } from "./members.js";
import { videoUrl } from "./chzzk.js";
import { OFFICIAL_CHANNEL_URL } from "./concert.js";
import { modeSendsRealtime, modeSendsSession } from "./modes.js";
import { kstDate, kstDateTime, stamp, oneLine, humanDuration } from "./util.js";
import { normalizeSensitivity } from "./sensitivity.js";
import { mentionFor, applyMention, cleanId } from "./mentions.js";
import { isQuietAt } from "./quiet.js";
import { cleanKeywords } from "./keywords.js";
import { sessionSparkline } from "./sparkline.js";
import { sessionButtonRow } from "./vodlink.js";
import { bestPeak } from "./peaks.js";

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
    (peak, index) =>
      `**${index + 1}.** [${stamp(peak.offsetSec)}](${videoUrl(session.videoNo, peak.offsetSec)}) · ${peak.reason}` +
      (peak.stageName ? ` · 🎤 [멤버 등장: ${peak.stageName}]` : "")
  );
  // 🎤 콘서트 무대 감지 — 공식 채널 세션이면 [멤버 등장: OOO] 태그를 따로 보여 준다(최대 3개).
  const stages = Array.isArray(session.stages) ? session.stages.slice(0, 3) : [];
  if (stages.length) {
    lines.push("", ...stages.map((row) => `🎤 [멤버 등장: ${row.memberName}] ${stamp(row.offsetSec)}`));
  }
  // 방송 전체의 화력 흐름을 14칸 스파크라인으로 압축해 붙인다.
  const spark = sessionSparkline(session);
  const head = lines.join("\n") || "채팅이 크게 터진 구간을 찾지 못했어요.";
  const description = spark ? `${head}\n\n📈 채팅 흐름\n\`${spark}\`` : head;
  return {
    author: { name: `${member.name} · 하이라이트` },
    title: oneLine(session.title || "제목 없는 방송", 240),
    url: videoUrl(session.videoNo, peaks.length ? peaks[0].offsetSec : 0),
    color: colorInt(member.color),
    description,
    footer: {
      text: `비공식 팬 도구 · ${kstDateTime(session.openAt)} 방송 · 채팅 ${Number(session.chat || 0).toLocaleString("ko-KR")}건`,
    },
  };
}

/**
 * 방송 한 건 -> 알림 본문.
 * 아래 [📋 타임라인 복사] 버튼과, 다시보기가 붙어 있으면 [🎬 최고 화력 시점] 링크 버튼을 함께 붙인다.
 */
export function buildSessionPayload(member, session, options = {}) {
  const payload = { embeds: [buildHighlightEmbed(member, session, options)], allowed_mentions: { parse: [] } };
  const row = sessionButtonRow(session);
  if (row) payload.components = [row];
  return payload;
}

/** 실시간 알림 첫 줄 — 어떤 이유로 울렸는지에 따라 달라진다. */
export const REALTIME_HEADS = {
  spike: "**지금 채팅이 확 터졌어요.**",
  question: "**지금 채팅창에 ? 반응이 몰렸어요.**",
  active: "**지금 채팅창이 아주 활발해요.**",
};

/** 생방 중 지금 터진 순간 -> 임베드. */
export function buildRealtimeEmbed(member, { session, summary = {}, now = Date.now() } = {}) {
  const openAt = Number(session && session.openAt) || 0;
  const elapsedSec = openAt ? Math.max(0, Math.floor((Number(now) - openAt) / 1000)) : 0;
  const ratio = Number(summary.ratio) || 0;
  const perMin = Math.max(0, Math.round(Number(summary.perMin != null ? summary.perMin : summary.chatPerMin) || 0));
  const laughShare = Number(summary.laughShare) || 0;
  const questionShare = Number(summary.questionShare) || 0;
  const donations = Math.max(0, Math.floor(Number(summary.donations) || 0));
  const trigger = String(summary.trigger || "spike");

  const lines = [REALTIME_HEADS[trigger] || REALTIME_HEADS.spike, `· 평소의 ${ratio.toFixed(1)}배 · 분당 ${perMin}건`];
  // 예전엔 무조건 `ㅋㅋ X%`가 찍혔다 — 실제로 몰렸을 때만 붙인다.
  const bits = [];
  if (laughShare >= 0.25) bits.push(`ㅋㅋ ${Math.round(laughShare * 100)}%`);
  if (questionShare >= 0.2) bits.push(`? 반응 ${Math.round(questionShare * 100)}%`);
  if (donations) bits.push(`후원 ${donations}건`);
  if (bits.length) lines.push(`· ${bits.join(" · ")}`);
  // 최근 20초 버퍼에서 뽑은 인기 단어 최대 3개.
  const keywords = cleanKeywords(summary.keywords);
  if (keywords.length) lines.push(`💬 주요 반응 · ${keywords.join(" · ")}`);
  const stage = summary.stage && summary.stage.memberName ? summary.stage : null;
  if (stage) lines.push(`🎤 [멤버 등장: ${stage.memberName}]`);
  if (elapsedSec) lines.push(`· 방송 시작 후 ${humanDuration(elapsedSec)}`);

  return {
    author: { name: `${member.name} · 지금 하이라이트` },
    title: oneLine((session && session.title) || "방송 중", 240),
    url: `https://chzzk.naver.com/live/${member.channelId}`,
    color: colorInt(member.color),
    description: lines.join("\n"),
    footer: { text: "비공식 팬 도구 · 실시간 화력 감지" },
  };
}

/** 생방 실시간 알림 본문. */
export function buildRealtimePayload(member, event = {}) {
  return { embeds: [buildRealtimeEmbed(member, event)], allowed_mentions: { parse: [] } };
}

/** 🎤 콘서트 무대·멤버 등장 알림 임베드 — "🎤 지금 {멤버} 무대/등장 중!" */
export function buildStageEmbed(event = {}) {
  const member = event.member || findMember(event.memberId) || {};
  const name = event.memberName || member.name || "멤버";
  const seconds = Math.max(1, Math.round((Number(event.windowMs) || 30000) / 1000));
  return {
    title: `🎤 지금 ${name} 무대/등장 중!`,
    url: OFFICIAL_CHANNEL_URL,
    color: colorInt(member.color),
    description: `최근 ${seconds}초 동안 채팅에서 **${Number(event.mentions) || 0}번** 언급됐어요.\n· 공식 채널 · ${oneLine((event.session && event.session.title) || "스텔라이브 크리스마스 콘서트", 80)}`,
    footer: { text: "비공식 팬 도구 · 콘서트 무대 감지" },
    timestamp: new Date(Number(event.at) || Date.now()).toISOString(),
  };
}

/**
 * 멤버 등장 알림을 개인/테스트 채널 한 곳에만 보낸다 — 공개 구독 서버 전체로는 보내지 않는다.
 * @returns {Promise<number>} 보냈으면 1, 채널이 없거나 실패하면 0
 */
export async function notifyStage({ client, event, channelId, log = () => {} }) {
  const id = String(channelId == null ? "" : channelId).replace(/\D/g, "");
  if (!client || !event || !id) return 0;
  const channel = await resolveChannel(client, id);
  if (!channel) {
    log(`[clip] 멤버 등장 알림 채널(${id})을 찾지 못했어요`);
    return 0;
  }
  try {
    await channel.send({ embeds: [buildStageEmbed(event)], allowed_mentions: { parse: [] } });
    return 1;
  } catch (error) {
    log(`[clip] 멤버 등장 알림 실패 — ${error && error.message ? error.message : error}`);
    return 0;
  }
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

/** 서버장 id — 설정에 저장해 둔 값, 없으면 클라이언트 캐시에서. */
export function ownerIdOf(client, guild) {
  const stored = cleanId(guild && guild.mentionOwnerId);
  if (stored) return stored;
  const id = String((guild && (guild.id || guild.guildId)) || "");
  const cache = client && client.guilds && client.guilds.cache;
  const found = cache && typeof cache.get === "function" ? cache.get(id) : null;
  return found && found.ownerId ? cleanId(found.ownerId) : "";
}

/** 서버 설정에 맞는 멘션을 본문에 붙인다(없으면 멘션 없음). */
export function payloadWithMention(payload, guild, { client = null, channel = null } = {}) {
  const ownerId = (channel && channel.guild && channel.guild.ownerId) || ownerIdOf(client, guild);
  return applyMention(payload, mentionFor(guild, { ownerId }));
}

/**
 * 방송 하나를 구독한 서버들에 보낸다.
 * @returns {Promise<number>} 보낸 채널 수
 */
export async function notifySession({ client, store, session, top = 5, log = () => {} }) {
  if (!client || !session || !session.videoNo) return 0;
  const member = findMember(session.memberId);
  if (!member) return 0;

  const base = buildSessionPayload(member, session, { top });
  let sent = 0;
  for (const guild of store.guilds()) {
    if (!modeSendsSession(guild.mode)) continue;
    if (!guildWantsMember(guild, member.id)) continue;
    if ((session.notified || {})[guild.id]) continue;
    const channel = await resolveChannel(client, guild.channelId);
    if (!channel) {
      log(`[clip] ${guild.id} 채널(${guild.channelId})을 찾지 못했어요`);
      continue;
    }
    // 방종 요약은 방해금지 시간대에도 정상 발송한다(멘션만 서버 설정을 따른다).
    const payload = payloadWithMention(base, guild, { client, channel });
    try {
      const message = await channel.send(payload);
      store.markNotified(session.id, guild.id);
      // 다시보기가 늦게 붙는 경우를 대비해 방종 요약 메시지 자리도 적어 둔다.
      const messageId = message && message.id ? String(message.id) : "";
      if (messageId && typeof store.setSummaryMessage === "function") {
        const best = bestPeak(session);
        store.setSummaryMessage(session.id, guild.id, {
          channelId: (channel && channel.id) || guild.channelId,
          messageId,
          offsetSec: best ? Number(best.offsetSec) || 0 : 0,
        });
      }
      sent += 1;
    } catch (error) {
      log(`[clip] ${guild.id} 전송 실패 — ${error && error.message ? error.message : error}`);
    }
  }
  return sent;
}

/**
 * 생방 중 터진 순간을 실시간 알림으로 구독한 서버들에 보낸다. 같은 방송의 쿨타임은 부르는 쪽이 지킨다.
 * @returns {Promise<number>} 보낸 채널 수
 */
export async function notifyRealtime({ client, store, event, log = () => {} }) {
  if (!client || !event || !event.member) return 0;
  const member = findMember(event.member.id) || event.member;
  const base = buildRealtimePayload(member, event);
  const now = Number(event.at) || Date.now();
  // 이벤트가 어느 민감도에서 울렸는지 알면 그 민감도의 서버에만 보낸다.
  const wanted = event.sensitivity ? normalizeSensitivity(event.sensitivity) : "";
  let sent = 0;
  for (const guild of store.guilds()) {
    if (!modeSendsRealtime(guild.mode)) continue;
    if (!guildWantsMember(guild, member.id)) continue;
    if (wanted && normalizeSensitivity(guild.sensitivity) !== wanted) continue;
    // 야간 방해금지 시간대에는 이 서버로 가는 실시간 알림을 조용히 건너뛴다(방종 요약은 정상).
    if (isQuietAt(guild, now)) continue;
    const channel = await resolveChannel(client, guild.channelId);
    if (!channel) {
      log(`[clip] ${guild.id} 채널(${guild.channelId})을 찾지 못했어요`);
      continue;
    }
    const payload = payloadWithMention(base, guild, { client, channel });
    try {
      const message = await channel.send(payload);
      sent += 1;
      // 이 알림이 어느 초에 울렸는지 적어 둔다 — 다시보기가 붙으면 그 자리로 가는 버튼을 달기 위해.
      const messageId = message && message.id ? String(message.id) : "";
      const sessionId = String((event.session && event.session.id) || "");
      if (messageId && sessionId && typeof store.addRealtimeMessage === "function") {
        const openAt = Number(event.session && event.session.openAt) || 0;
        store.addRealtimeMessage(sessionId, {
          channelId: (channel && channel.id) || guild.channelId,
          messageId,
          guildId: guild.id,
          offsetSec: openAt ? Math.max(0, Math.floor((now - openAt) / 1000)) : 0,
          at: now,
        });
      }
    } catch (error) {
      log(`[clip] ${guild.id} 실시간 알림 실패 — ${error && error.message ? error.message : error}`);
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
