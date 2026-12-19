// 디스크 JSON 저장소 — 재시작해도 설정·세션·피크가 남는다.
//
//   {DATA_DIR}/settings.json   길드별 구독 설정 · 봇 공지 수신 설정, 멤버별 마지막 방송, 누적 카운터
//   {DATA_DIR}/sessions.json   방송 세션과 피크(방송당 최대 5개), 화력 흐름(1분 칸), 다시보기 연결 결과
//   {DATA_DIR}/events.json     서버 변동 기록 — 알림 설정·해제·참여·추방 (최근 100건)
//
// 쓰기는 2초 모아서 한 번에 하고, 임시 파일에 쓴 뒤 이름을 바꿔 반쯤 쓰인 파일이 남지 않게 한다.
// 세션은 최근 MAX_SESSIONS개만 남겨 메모리·디스크가 계속 커지지 않는다.

import fs from "node:fs";
import path from "node:path";
import { normalizeMode } from "./modes.js";
import { normalizeSensitivity, SENSITIVITY_DEFAULT } from "./sensitivity.js";
import { normalizeMentionType, cleanId, MENTION_DEFAULT } from "./mentions.js";
import { normalizeQuietHours, QUIET_OFF } from "./quiet.js";

export const STORE_VERSION = 1;
export const MAX_SESSIONS = 400;
export const MAX_PEAKS = 5;
export const MAX_EVENTS = 100;
/** 세션당 다시보기 버튼을 달 실시간 알림 메시지를 이만큼만 기억한다(쿨타임 5분 × 20 = 100분치). */
export const MAX_REALTIME_MESSAGES = 20;
/** 다시보기가 붙은 뒤 이 시간이 지난 세션은 버튼을 달러 돌아보지 않는다. */
export const VOD_LINK_HOURS = 72;
/** 1분 칸 화력 흐름을 세션당 최대 이만큼 남긴다(12시간). 그 뒤는 마지막 칸에 합칩니다. */
export const MAX_STAGES = 30;
export const MAX_FLOW_BUCKETS = 720;
export const FLOW_STEP_SEC = 60;

const SETTINGS_FILE = "settings.json";
const SESSIONS_FILE = "sessions.json";
const EVENTS_FILE = "events.json";

export const EVENT_TYPES = ["notice_on", "notice_off", "join", "leave"];

function readJson(file, fallback) {
  try {
    const text = fs.readFileSync(file, "utf8");
    const data = JSON.parse(text);
    return data && typeof data === "object" ? data : fallback;
  } catch (e) {
    return fallback;
  }
}

function writeJson(file, data) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

function emptySettings() {
  return {
    version: STORE_VERSION,
    guilds: {},
    // `/봇 공지받기` — 하이라이트 구독과 별개로 공지 수신만 정한 서버도 담는다.
    announcements: {},
    members: {},
    counters: { sessions: 0, peaks: 0, posts: 0, digests: 0, realtime: 0 },
    savedAt: 0,
  };
}

function emptySessions() {
  return { version: STORE_VERSION, sessions: [], savedAt: 0 };
}

function emptyEvents() {
  return { version: STORE_VERSION, events: [], savedAt: 0 };
}

function cleanText(value, max) {
  return String(value == null ? "" : value)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** 이벤트 한 줄을 다듬는다 — 종류가 없거나 모르는 종류이면 null. */
export function normalizeEvent(input, now = Date.now()) {
  if (!input || typeof input !== "object") return null;
  const type = String(input.type || "").trim();
  if (!EVENT_TYPES.includes(type)) return null;
  const at = Number(input.at);
  return {
    type,
    guildId: String(input.guildId || ""),
    guildName: cleanText(input.guildName, 80),
    actor: cleanText(input.actor, 60),
    detail: cleanText(input.detail, 120),
    at: Number.isFinite(at) && at > 0 ? at : now,
  };
}

function normalizeGuild(raw) {
  if (!raw || typeof raw !== "object") return null;
  const channelId = String(raw.channelId || "").replace(/\D/g, "");
  if (!channelId) return null;
  const members = raw.members === "all" ? "all" : (Array.isArray(raw.members) ? raw.members.map(String) : "all");
  const mode = normalizeMode(raw.mode);
  const sensitivity = normalizeSensitivity(raw.sensitivity);
  const mention = normalizeMentionType(raw.mention);
  const mentionRoleId = mention === "role" ? cleanId(raw.mentionRoleId) : "";
  const mentionOwnerId = mention === "owner" ? cleanId(raw.mentionOwnerId) : "";
  const quiet = normalizeQuietHours(raw.quietStart, raw.quietEnd);
  return {
    channelId,
    guildName: cleanText(raw.guildName, 80),
    members,
    mode,
    sensitivity,
    // 멘션 종류를 '원하는 역할'로 골랐는데 역할 id 가 없으면 멘션 없음으로 내린다.
    mention: mention === "role" && !mentionRoleId ? MENTION_DEFAULT : mention,
    mentionRoleId,
    // `/서버현황` 이 다른 서버에서 역할 이름으로 보여 줄 수 있게 이름도 둔다(id 만으로는 읽을 수 없다).
    mentionRoleName: mention === "role" && mentionRoleId ? cleanText(raw.mentionRoleName, 100) : "",
    mentionOwnerId,
    quietStart: quiet ? quiet.start : QUIET_OFF,
    quietEnd: quiet ? quiet.end : QUIET_OFF,
    digestDate: String(raw.digestDate || ""),
    updatedAt: Number(raw.updatedAt) || 0,
  };
}

/**
 * `/봇 공지받기` 설정 한 건을 다듬는다.
 *  · 받기(enabled:true)는 채널 id 가 꼭 있어야 한다.
 *  · 받지 않기(enabled:false)는 채널이 비어도 된다(예전 채널은 있으면 남긴다).
 */
export function normalizeAnnouncement(raw, guildId = "") {
  if (!raw || typeof raw !== "object") return null;
  const id = cleanId(raw.guildId || guildId);
  if (!id) return null;
  const enabled = raw.enabled !== false;
  const channelId = cleanId(raw.channelId);
  if (enabled && !channelId) return null;
  const mention = normalizeMentionType(raw.mention);
  const mentionRoleId = mention === "role" ? cleanId(raw.mentionRoleId) : "";
  const mentionOwnerId = mention === "owner" ? cleanId(raw.mentionOwnerId) : "";
  return {
    guildId: id,
    guildName: cleanText(raw.guildName, 80),
    channelId,
    enabled,
    mention: mention === "role" && !mentionRoleId ? MENTION_DEFAULT : mention,
    mentionRoleId,
    mentionRoleName: mention === "role" && mentionRoleId ? cleanText(raw.mentionRoleName, 100) : "",
    mentionOwnerId,
    updatedAt: Number(raw.updatedAt) || 0,
  };
}

function sessionIdOf(session) {
  return String(session.id || "");
}

/**
 * 저장소 하나.
 * @param {{dir: string, log?: Function, now?: Function, flushMs?: number}} options
 */
export function createStore({ dir, log = () => {}, now = Date.now, flushMs = 2000 } = {}) {
  const base = path.resolve(dir || path.join(process.cwd(), "data"));
  fs.mkdirSync(base, { recursive: true });

  const settingsPath = path.join(base, SETTINGS_FILE);
  const sessionsPath = path.join(base, SESSIONS_FILE);
  const eventsPath = path.join(base, EVENTS_FILE);

  const settings = { ...emptySettings(), ...readJson(settingsPath, emptySettings()) };
  settings.guilds = settings.guilds && typeof settings.guilds === "object" ? settings.guilds : {};
  settings.announcements =
    settings.announcements && typeof settings.announcements === "object" ? settings.announcements : {};
  settings.members = settings.members && typeof settings.members === "object" ? settings.members : {};
  settings.counters = { ...emptySettings().counters, ...(settings.counters || {}) };

  const sessionData = { ...emptySessions(), ...readJson(sessionsPath, emptySessions()) };
  const sessions = Array.isArray(sessionData.sessions) ? sessionData.sessions : [];

  const eventsData = { ...emptyEvents(), ...readJson(eventsPath, emptyEvents()) };
  const events = Array.isArray(eventsData.events) ? eventsData.events.filter((row) => row && typeof row === "object" && row.type) : [];

  let settingsDirty = false;
  let sessionsDirty = false;
  let eventsDirty = false;
  let timer = null;

  function schedule() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      flush();
    }, Math.max(200, Number(flushMs) || 2000));
    if (typeof timer.unref === "function") timer.unref();
  }

  function flush({ force = false } = {}) {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (settingsDirty || force) {
      settings.savedAt = now();
      try {
        writeJson(settingsPath, settings);
        settingsDirty = false;
      } catch (error) {
        log(`[store] 설정을 저장하지 못했어요 — ${error && error.message ? error.message : error}`);
      }
    }
    if (sessionsDirty || force) {
      sessionData.sessions = sessions;
      sessionData.savedAt = now();
      try {
        writeJson(sessionsPath, sessionData);
        sessionsDirty = false;
      } catch (error) {
        log(`[store] 세션을 저장하지 못했어요 — ${error && error.message ? error.message : error}`);
      }
    }
    if (eventsDirty || force) {
      eventsData.events = events;
      eventsData.savedAt = now();
      try {
        writeJson(eventsPath, eventsData);
        eventsDirty = false;
      } catch (error) {
        log(`[store] 기록을 저장하지 못했어요 — ${error && error.message ? error.message : error}`);
      }
    }
  }

  function touchSettings() {
    settingsDirty = true;
    schedule();
  }

  function touchSessions() {
    sessionsDirty = true;
    schedule();
  }

  function touchEvents() {
    eventsDirty = true;
    schedule();
  }

  /** 서버 변동 기록 하나를 맨 앞에 더한다(최근 MAX_EVENTS건). */
  function addEvent(input) {
    const row = normalizeEvent(input, now());
    if (!row) return null;
    events.unshift(row);
    if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
    touchEvents();
    return row;
  }

  /** 최근 서버 변동 기록(최신순). */
  function recentEvents({ limit = MAX_EVENTS } = {}) {
    const size = Math.max(1, Math.min(MAX_EVENTS, Number(limit) || MAX_EVENTS));
    return events.slice(0, size);
  }

  function trimSessions() {
    if (sessions.length <= MAX_SESSIONS) return;
    const drop = sessions.length - MAX_SESSIONS;
    // 오래된 것부터 버린다(배열은 최신이 앞).
    const ended = sessions.filter((s) => s.ended).length;
    if (ended >= drop) {
      let left = drop;
      for (let i = sessions.length - 1; i >= 0 && left > 0; i -= 1) {
        if (sessions[i].ended) {
          sessions.splice(i, 1);
          left -= 1;
        }
      }
    }
    if (sessions.length > MAX_SESSIONS) sessions.length = MAX_SESSIONS;
  }

  function guilds() {
    return Object.entries(settings.guilds).map(([id, raw]) => ({ id, ...normalizeGuild(raw) })).filter((g) => g.channelId);
  }

  function guild(guildId) {
    const found = normalizeGuild(settings.guilds[String(guildId)]);
    return found ? { id: String(guildId), ...found } : null;
  }

  function setGuild(guildId, input = {}) {
    const id = String(guildId || "").replace(/\D/g, "");
    if (!id) return null;
    // 길드 이름을 함께 받으면 저장해 둔다 — 나중에 서버가 사라져도 기록에 이름을 남길 수 있게.
    const previousName = settings.guilds[id] && settings.guilds[id].guildName ? settings.guilds[id].guildName : "";
    const next = normalizeGuild({ ...input, guildName: input.guildName || previousName, updatedAt: now() });
    if (!next) return null;
    settings.guilds[id] = next;
    touchSettings();
    return { id, ...next };
  }

  function removeGuild(guildId) {
    const id = String(guildId || "");
    if (!settings.guilds[id]) return false;
    delete settings.guilds[id];
    touchSettings();
    return true;
  }

  function setDigestDate(guildId, date) {
    const id = String(guildId || "");
    const row = normalizeGuild(settings.guilds[id]);
    if (!row) return;
    settings.guilds[id] = { ...row, digestDate: String(date || "") };
    touchSettings();
  }

  /** 서버 하나의 `/봇 공지받기` 설정. 없으면 null. */
  function announcement(guildId) {
    const id = cleanId(guildId);
    if (!id) return null;
    return normalizeAnnouncement(settings.announcements[id], id);
  }

  /** `/봇 공지받기` 설정이 있는 서버 전부. */
  function announcements() {
    return Object.entries(settings.announcements)
      .map(([id, raw]) => normalizeAnnouncement(raw, id))
      .filter(Boolean);
  }

  /**
   * `/봇 공지받기` 설정을 저장한다. 안 넘긴 값은 이전 값을 지킨다.
   * @returns {object|null} 저장한 기록(받기는 채널 id 가 없으면 null)
   */
  function setAnnouncement(guildId, input = {}) {
    const id = cleanId(guildId);
    if (!id) return null;
    const prev = normalizeAnnouncement(settings.announcements[id], id) || {};
    const enabled = input.enabled === undefined ? prev.enabled !== false : input.enabled !== false;
    const merged = {
      guildId: id,
      guildName: input.guildName || prev.guildName || "",
      channelId: input.channelId !== undefined ? input.channelId : prev.channelId || "",
      enabled,
      mention: input.mention !== undefined ? input.mention : prev.mention,
      mentionRoleId: input.mentionRoleId !== undefined ? input.mentionRoleId : prev.mentionRoleId || "",
      mentionRoleName: input.mentionRoleName !== undefined ? input.mentionRoleName : prev.mentionRoleName || "",
      mentionOwnerId: input.mentionOwnerId !== undefined ? input.mentionOwnerId : prev.mentionOwnerId || "",
      updatedAt: now(),
    };
    const next = normalizeAnnouncement(merged, id);
    if (!next) return null;
    settings.announcements[id] = next;
    touchSettings();
    return next;
  }

  /** 서버가 봇을 내보내면 공지 수신 설정도 지운다. */
  function removeAnnouncement(guildId) {
    const id = cleanId(guildId);
    if (!id || !settings.announcements[id]) return false;
    delete settings.announcements[id];
    touchSettings();
    return true;
  }

  function memberState(memberId) {
    return settings.members[String(memberId)] || null;
  }

  function setMemberState(memberId, state = {}) {
    settings.members[String(memberId)] = { ...settings.members[String(memberId)], ...state, at: now() };
    touchSettings();
  }

  function startSession({ member, live, at }) {
    const memberId = String(member && member.id ? member.id : "");
    if (!memberId) return null;
    const liveId = String((live && live.liveId) || "");
    const existing = sessions.find(
      (s) => s.memberId === memberId && !s.ended && (liveId ? s.liveId === liveId : true)
    );
    if (existing) return existing;

    const openAt = Number(live && live.openAt) || Number(at) || now();
    const session = {
      id: `${memberId}:${liveId || openAt}`,
      memberId,
      memberName: String(member.name || ""),
      channelId: String((member && member.channelId) || ""),
      liveId,
      title: String((live && live.title) || ""),
      openAt,
      endAt: 0,
      ended: false,
      peaks: [],
      chat: 0,
      videoNo: 0,
      videoUrl: "",
      tried: 0,
      lastTryAt: 0,
      notified: {},
      digest: {},
      realtime: { lastAt: 0, count: 0, byLevel: {} },
      // 생방 중 보낸 실시간 알림 메시지 자리 — 다시보기가 붙으면 [🎬 그 시점 바로 열기] 버튼을 단다.
      realtimeMessages: [],
      // 방종 요약 메시지 자리(길드 id -> { channelId, messageId, offsetSec }) — 마찬가지로 버튼을 단다.
      summaryMessages: {},
      // 다시보기 버튼을 다 달았으면 그 시각(0 이면 아직).
      vodLinkedAt: 0,
      // 방송 전체의 1분 칸 채팅 수 — 방종 요약의 스파크라인에 쓴다.
      flow: [],
      flowStepSec: FLOW_STEP_SEC,
      // 🎤 콘서트 무대·멤버 등장 감지 시점 — 타임라인·하이라이트에 [멤버 등장: OOO] 로 붙는다.
      stages: [],
      createdAt: now(),
    };
    sessions.unshift(session);
    settings.counters.sessions += 1;
    touchSessions();
    touchSettings();
    trimSessions();
    return session;
  }

  function getSession(sessionId) {
    const id = String(sessionId || "");
    return sessions.find((s) => sessionIdOf(s) === id) || null;
  }

  function activeSession(memberId) {
    return sessions.find((s) => s.memberId === String(memberId) && !s.ended) || null;
  }

  /** 피크 하나를 세션에 더한다. 방송당 MAX_PEAKS개만 남긴다. */
  function addPeak(sessionId, peak, { warmupSec = 0 } = {}) {
    const session = getSession(sessionId);
    if (!session || !peak) return null;
    const offsetSec = Math.max(0, Math.floor((Number(peak.at) - Number(session.openAt)) / 1000));
    // 방송 시작 직후(기본 10분) 구간은 오프닝 인사로 터지는 자리라 후보로 남기지 않는다.
    const skipSec = Number.isFinite(Number(warmupSec)) ? Math.max(0, Math.floor(Number(warmupSec))) : 0;
    if (skipSec > 0 && offsetSec < skipSec) return null;
    const row = {
      at: Number(peak.at) || now(),
      offsetSec,
      reason: String(peak.reason || ""),
      count: Number(peak.count) || 0,
      ratio: Number(peak.ratio) || 0,
      perMin: Number(peak.perMin) || 0,
      donations: Number(peak.donations) || 0,
      laughShare: Number(peak.laughShare) || 0,
      questionShare: Number(peak.questionShare) || 0,
      score: Number(peak.score) || Number(peak.count) || 0,
      keywords: Array.isArray(peak.keywords) ? peak.keywords.map(String).slice(0, 3) : [],
      stageName: peak.stageName ? String(peak.stageName).slice(0, 60) : "",
    };
    session.peaks.push(row);
    session.peaks.sort((a, b) => b.score - a.score || b.ratio - a.ratio);
    if (session.peaks.length > MAX_PEAKS) session.peaks.length = MAX_PEAKS;
    session.chat += Number(peak.count) || 0;
    settings.counters.peaks += 1;
    touchSessions();
    touchSettings();
    return row;
  }

  /**
   * 🎤 무대·멤버 등장 이벤트 하나를 세션에 남긴다(최근 MAX_STAGES개).
   * 같은 멤버가 30초 안에 또 찍히면 중복으로 쌓지 않는다.
   */
  function addStage(sessionId, stage) {
    const session = getSession(sessionId);
    if (!session || !stage) return null;
    if (!Array.isArray(session.stages)) session.stages = [];
    const offsetSec = Math.max(0, Math.floor((Number(stage.at) - Number(session.openAt)) / 1000));
    const memberId = String(stage.memberId || "");
    if (session.stages.some((row) => row.memberId === memberId && Math.abs(Number(row.offsetSec) - offsetSec) < 30)) return null;
    const row = {
      at: Number(stage.at) || now(),
      offsetSec,
      memberId,
      memberName: String(stage.memberName || "").slice(0, 60),
      mentions: Math.max(0, Math.floor(Number(stage.mentions) || 0)),
    };
    session.stages.push(row);
    session.stages.sort((a, b) => Number(a.offsetSec) - Number(b.offsetSec));
    if (session.stages.length > MAX_STAGES) session.stages.splice(0, session.stages.length - MAX_STAGES);
    touchSessions();
    return row;
  }

  /**
   * 방송 시작 워밍업(기본 10분) 안쪽에 찍힌 피크를 걷어낸다 — 예전 규칙으로 저장된 구간을 다시 붙을 때 정리한다.
   * @returns {number} 지운 피크 수
   */
  function prunePeaks(sessionId, { warmupSec = 0 } = {}) {
    const session = getSession(sessionId);
    if (!session || !Array.isArray(session.peaks)) return 0;
    const skipSec = Number.isFinite(Number(warmupSec)) ? Math.max(0, Math.floor(Number(warmupSec))) : 0;
    if (skipSec <= 0) return 0;
    const before = session.peaks.length;
    session.peaks = session.peaks.filter((peak) => Number(peak && peak.offsetSec) >= skipSec);
    const removed = before - session.peaks.length;
    if (removed) touchSessions();
    return removed;
  }

  function endSession(sessionId, endAt) {
    const session = getSession(sessionId);
    if (!session || session.ended) return session;
    session.ended = true;
    session.endAt = Number(endAt) || now();
    touchSessions();
    return session;
  }

  /** 다시보기를 아직 못 붙인, 끝난 세션. (오래된 것부터) */
  function pendingBackfill({ minAgeMs = 2 * 60 * 1000, maxTries = 10, retryMs = 5 * 60 * 1000, limit = 5 } = {}) {
    const at = now();
    const out = [];
    for (let i = sessions.length - 1; i >= 0; i -= 1) {
      const s = sessions[i];
      if (!s.ended || s.videoNo) continue;
      if (!s.endAt) continue;
      if (at - s.endAt < minAgeMs) continue;
      if (s.tried >= maxTries) continue;
      if (s.lastTryAt && at - s.lastTryAt < retryMs) continue;
      out.push(s);
      if (out.length >= limit) break;
    }
    return out;
  }

  function markTried(sessionId) {
    const session = getSession(sessionId);
    if (!session) return;
    session.tried = (Number(session.tried) || 0) + 1;
    session.lastTryAt = now();
    touchSessions();
  }

  function setVideo(sessionId, videoNo) {
    const session = getSession(sessionId);
    if (!session) return null;
    session.videoNo = Number(videoNo) || 0;
    touchSessions();
    return session;
  }

  function markNotified(sessionId, guildId) {
    const session = getSession(sessionId);
    if (!session) return;
    session.notified = { ...(session.notified || {}), [String(guildId)]: now() };
    touchSessions();
  }

  function markDigested(sessionId, guildId) {
    const session = getSession(sessionId);
    if (!session) return;
    session.digest = { ...(session.digest || {}), [String(guildId)]: now() };
    touchSessions();
  }

  /** 생방 중 실시간 알림을 보낸 시각을 적는다(같은 방송 쿨타임 기준 · 민감도별로 따로). */
  function markRealtime(sessionId, at, level = "normal") {
    const session = getSession(sessionId);
    if (!session) return null;
    const before = session.realtime || {};
    const byLevel = { ...(before.byLevel || {}) };
    byLevel[String(level)] = Number(at) || now();
    session.realtime = {
      lastAt: Number(at) || now(),
      count: (Number(before.count) || 0) + 1,
      byLevel,
    };
    settings.counters.realtime = (Number(settings.counters.realtime) || 0) + 1;
    touchSessions();
    touchSettings();
    return session;
  }

  /**
   * 방송 중 한 칸(10초)의 채팅 수를 1분 칸 흐름에 더한다 — 방종 요약 스파크라인용.
   * 세션이 12시간(720칸)을 넘으면 마지막 칸에 합칩니다.
   */  function recordFlow(sessionId, offsetSec, count) {
    const session = getSession(sessionId);
    if (!session) return null;
    if (!Array.isArray(session.flow)) session.flow = [];
    if (!session.flowStepSec) session.flowStepSec = FLOW_STEP_SEC;
    const off = Math.max(0, Math.floor(Number(offsetSec) || 0));
    const step = Math.max(1, Number(session.flowStepSec) || FLOW_STEP_SEC);
    const idx = Math.min(MAX_FLOW_BUCKETS - 1, Math.floor(off / step));
    while (session.flow.length <= idx) session.flow.push(0);
    session.flow[idx] = (Number(session.flow[idx]) || 0) + Math.max(0, Math.floor(Number(count) || 0));
    touchSessions();
    return session.flow;
  }

  /**
   * 생방 중 보낸 실시간 알림 메시지 자리를 적어 둔다 — 다시보기가 붙으면 그 초로 가는 버튼을 달기 위해.
   * 같은 메시지를 두 번 적지 않고, 최근 MAX_REALTIME_MESSAGES개만 남긴다.
   */
  function addRealtimeMessage(sessionId, row = {}) {
    const session = getSession(sessionId);
    if (!session) return null;
    const channelId = cleanId(row.channelId);
    const messageId = cleanId(row.messageId);
    if (!channelId || !messageId) return null;
    if (!Array.isArray(session.realtimeMessages)) session.realtimeMessages = [];
    if (session.realtimeMessages.some((m) => m && String(m.messageId) === messageId)) return session;
    session.realtimeMessages.push({
      channelId,
      messageId,
      guildId: cleanId(row.guildId),
      offsetSec: Math.max(0, Math.floor(Number(row.offsetSec) || 0)),
      at: Number(row.at) || now(),
    });
    if (session.realtimeMessages.length > MAX_REALTIME_MESSAGES) {
      session.realtimeMessages.splice(0, session.realtimeMessages.length - MAX_REALTIME_MESSAGES);
    }
    touchSessions();
    return session;
  }

  /** 방종 요약 메시지 자리를 길드별로 적어 둔다. */
  function setSummaryMessage(sessionId, guildId, row = {}) {
    const session = getSession(sessionId);
    const id = cleanId(guildId);
    const channelId = cleanId(row.channelId);
    const messageId = cleanId(row.messageId);
    if (!session || !id || !channelId || !messageId) return null;
    if (!session.summaryMessages || typeof session.summaryMessages !== "object") session.summaryMessages = {};
    session.summaryMessages[id] = {
      channelId,
      messageId,
      offsetSec: Math.max(0, Math.floor(Number(row.offsetSec) || 0)),
      at: Number(row.at) || now(),
    };
    touchSessions();
    return session;
  }

  /** 다시보기 버튼을 달아 본 뒤 표시 — 같은 메시지를 두 번 훔치지 않게. */
  function markVodLinked(sessionId, at = 0) {
    const session = getSession(sessionId);
    if (!session) return null;
    session.vodLinkedAt = Number(at) || now();
    touchSessions();
    return session;
  }

  /**
   * 다시보기는 붙었는데 아직 시점 버튼을 못 단 세션(오래된 것부터).
   * @returns {Array}
   */
  function vodLinkPending({ limit = 3, maxAgeHours = VOD_LINK_HOURS } = {}) {
    const at = now();
    const out = [];
    const span = Math.max(0, Number(maxAgeHours) || 0) * 60 * 60 * 1000;
    for (let i = sessions.length - 1; i >= 0; i -= 1) {
      const s = sessions[i];
      if (!s.ended || !s.videoNo || s.vodLinkedAt) continue;
      const hasRows = Array.isArray(s.realtimeMessages) && s.realtimeMessages.length > 0;
      const hasSummary = s.summaryMessages && typeof s.summaryMessages === "object" && Object.keys(s.summaryMessages).length > 0;
      if (!hasRows && !hasSummary) continue;
      if (span && at - Number(s.endAt) > span) continue;
      out.push(s);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** 최근 세션(최신순). */
  function recent({ memberId = "", limit = 10, since = 0 } = {}) {
    const rows = [];
    for (const s of sessions) {
      if (memberId && s.memberId !== String(memberId)) continue;
      if (since && Number(s.openAt) < Number(since)) continue;
      rows.push(s);
      if (rows.length >= limit) break;
    }
    return rows;
  }

  /** 아침 요약 대상 — 그 길드에 아직 요약하지 않은, 시간 범위 안의 세션. */
  function digestTargets(guildId, { fromMs = 0, toMs = 0 } = {}) {
    const id = String(guildId || "");
    return sessions.filter((s) => {
      if (!s.ended || !s.videoNo) return false;
      if ((s.digest || {})[id]) return false;
      const at = Number(s.openAt);
      if (fromMs && at < fromMs) return false;
      if (toMs && at >= toMs) return false;
      return true;
    });
  }

  function bumpCounter(name, by = 1) {
    settings.counters[name] = (Number(settings.counters[name]) || 0) + by;
    touchSettings();
  }

  function stats() {
    const live = sessions.filter((s) => !s.ended).length;
    const withVideo = sessions.filter((s) => s.videoNo).length;
    return {
      sessions: sessions.length,
      open: live,
      withVideo,
      peaks: Number(settings.counters.peaks) || 0,
      guilds: Object.keys(settings.guilds).length,
      announcements: Object.keys(settings.announcements).length,
      digests: Number(settings.counters.digests) || 0,
      realtime: Number(settings.counters.realtime) || 0,
    };
  }

  return {
    dir: base,
    flush,
    guilds,
    guild,
    setGuild,
    removeGuild,
    setDigestDate,
    announcement,
    announcements,
    setAnnouncement,
    removeAnnouncement,
    memberState,
    setMemberState,
    startSession,
    getSession,
    activeSession,
    addPeak,
    addStage,
    prunePeaks,
    endSession,
    pendingBackfill,
    markTried,
    setVideo,
    markNotified,
    markDigested,
    markRealtime,
    addRealtimeMessage,
    setSummaryMessage,
    markVodLinked,
    vodLinkPending,
    recordFlow,
    recent,
    digestTargets,
    bumpCounter,
    stats,
    addEvent,
    events: recentEvents,
  };
}
