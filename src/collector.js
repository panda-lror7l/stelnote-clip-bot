// 15명 감시 — 1분에 한 번 방송 상태를 보고, 켜져 있는 멤버만 채팅 소켓에 붙는다.
//
//   · 방송 상태는 15채널을 병렬로 한 번에 본다(가벼운 JSON 한 장씩).
//   · 방송 중인 멤버만 채팅 토큰을 받아 소켓을 열고, 10초마다 그 칸의 채팅 수를 센다.
//   · 채팅 원문은 저장하지 않는다. 칸별 숫자(건수·ㅋ·?·후원)와, 터진 순간 최대 5개만 남긴다.
//   · 방송이 꺼지면 소켓을 닫고 세션을 닫는다(ended). 다시보기 연결은 backfill 이 맡는다.

import { fetchLiveStatus, fetchChatAccessToken } from "./chzzk.js";
import { openChat } from "./chat.js";
import { createSpikeDetector, isLaugh, isQuestion, FIRE_DEFAULTS } from "./fire.js";
import { buildLiveStats, liveRow, windowSummary, MAX_WINDOWS } from "./livestats.js";
import { checkRealtime, REALTIME_DEFAULTS, REALTIME_TRIGGER_LABELS } from "./realtime.js";
import { normalizeSensitivity, sensitivityConfig, SENSITIVITY_DEFAULT } from "./sensitivity.js";
import { extractKeywords, cleanKeywords, pruneTexts, KEYWORD_WINDOW_MS } from "./keywords.js";
import { OFFICIAL_MEMBER, inConcertWindow } from "./concert.js";
import { findMember } from "./members.js";
import { createStageDetector, STAGE_DEFAULTS } from "./stage.js";

export const POLL_MS = 60 * 1000;
export const WINDOW_SEC = 10;
export const CONNECT_RETRY_MS = 60 * 1000;

/** 워밍업 ms -> 초(저장 단계에서 쓰는 값). */
function warmupSecOf(warmupMs) {
  const n = Number(warmupMs);
  return Number.isFinite(n) ? Math.max(0, Math.ceil(n / 1000)) : 0;
}

function emptyBucket() {
  return { count: 0, laugh: 0, question: 0, donations: 0, donationAmount: 0 };
}

export function createCollector({
  store,
  config = {},
  log = () => {},
  fetchImpl = fetch,
  openChatImpl = openChat,
  now = Date.now,
  wantsRealtime = () => false,
  // 서버별 민감도까지 듣고 싶을 때 —
  //   (memberId, at) => ["normal", "sensitive", ...] (구독 서버들의 민감도 목록)
  // 없으면 예전처럼 wantsRealtime(memberId) 가 참이면 보통(normal) 하나로 본다.
  realtimeLevels = null,
  onRealtime = null,
  // 콘서트 당일 공식 채널에서 멤버 이름 언급이 몰리면 불리는 콜백(타임라인 태그·개인 채널 알림)
  onStage = null,
} = {}) {
  const members = Array.isArray(config.members) ? config.members : [];
  const pollMs = Number(config.pollMs) || POLL_MS;
  const windowSec = Number(config.windowSec) || WINDOW_SEC;
  const connectRetryMs = Number(config.connectRetryMs) || CONNECT_RETRY_MS;
  const fireOptions = { ...FIRE_DEFAULTS, windowSec, ...(config.fire || {}) };
  const realtimeOptions = { ...REALTIME_DEFAULTS, windowSec, ...(config.realtime || {}) };
  const stageOptions = { ...STAGE_DEFAULTS, ...(config.stage || {}) };

  const newState = (member) => ({
    member,
    live: null,
    session: null,
    socket: null,
    timer: null,
    detector: null,
    bucket: null,
    // 최근 20초 안의 채팅 원문을 인기 단어를 셀 때만 잠깐 들고 있는다(디스크에는 저장하지 않는다).
    texts: [],
    stats: { windows: [], startedAt: 0 },
    retryAt: 0,
    connecting: false,
    lastError: "",
    // 🎤 콘서트 무대 감지 — 공식 채널에만 쓴다.
    stage: null,
    lastStage: null,
    lastStageAt: 0,
  });

  const states = new Map();
  for (const member of members) states.set(member.id, newState(member));
  // 콘서트 당일(2026-12-20)에만 감시하는 공식 치지직 채널 — 시간대 밖이면 pollOne 이 거를고 쉰다.
  const concertMember = { ...OFFICIAL_MEMBER };
  if (!states.has(concertMember.id)) states.set(concertMember.id, newState(concertMember));

  /** 지금 감시 대상인 상태인지 — 공식 채널은 콘서트 시간대에만. */
  function isActive(state, at = now()) {
    if (!state || !state.member) return false;
    if (state.member.concert) return inConcertWindow(at);
    return true;
  }

  function activeCount(at = now()) {
    return [...states.values()].filter((state) => isActive(state, at)).length;
  }

  let pollTimer = null;
  let stopped = true;
  let polling = false;
  let polls = 0;
  let lastPollAt = 0;
  let lastPollError = "";

  function closeChat(state) {
    if (state.timer) {
      clearInterval(state.timer);
      state.timer = null;
    }
    if (state.socket) {
      const socket = state.socket;
      state.socket = null;
      try {
        socket.close();
      } catch (e) {
        // 이미 닫혔으면 그만.
      }
    }
    state.detector = null;
    state.bucket = null;
    state.texts = [];
    state.stats = { windows: [], startedAt: 0 };
    state.stage = null;
    state.lastStage = null;
    state.lastStageAt = 0;
  }

  /** 방송이 끝났거나 새 방송으로 바뀌었을 때 — 세션을 닫는다. */
  function finishSession(state, reason) {
    closeChat(state);
    const active = state.session || store.activeSession(state.member.id);
    state.session = null;
    if (!active) return null;
    const closed = store.endSession(active.id, now());
    log(
      `[clip] ${state.member.name} 방송 끝 (${reason}) · 피크 ${closed.peaks.length}개 · ${Math.round(
        (Number(closed.endAt) - Number(closed.openAt)) / 60000
      )}분`
    );
    return closed;
  }

  function takeBucket(state) {
    const bucket = state.bucket || emptyBucket();
    state.bucket = emptyBucket();
    return bucket;
  }

  function flush(state) {
    if (!state.session || !state.detector) return null;
    const bucket = takeBucket(state);
    const at = now();
    const openAt = Number(state.session.openAt) || 0;
    // 방송 시작(치지직 openDate) 후 지난 초 — 10분 워밍업을 재는 기준.
    const elapsedSec = openAt ? Math.max(0, Math.floor((at - openAt) / 1000)) : null;
    if (state.stats) {
      state.stats.windows.push({ at, ...bucket });
      if (state.stats.windows.length > MAX_WINDOWS) state.stats.windows.splice(0, state.stats.windows.length - MAX_WINDOWS);
    }
    // 인기 단어 — 최근 20초 버퍼에서 불용어를 빼고 가장 많이 보인 낱말 최대 3개.
    state.texts = pruneTexts(state.texts, at, { windowMs: KEYWORD_WINDOW_MS });
    const keywords = extractKeywords(state.texts);
    // 🎤 콘서트 무대 감지 — 공식 채널에서만, 같은 멤버는 쿨다운 동안 한 번.
    const stageEvents = state.stage ? state.stage.flush(at) : [];
    for (const event of stageEvents) {
      const name = memberNameOf(event.memberId);
      event.memberName = name;
      state.lastStage = event;
      state.lastStageAt = at;
      const savedStage = typeof store.addStage === "function" ? store.addStage(state.session.id, event) : null;
      if (savedStage) {
        log(
          `[clip] 🎤 멤버 등장 — ${name} · 최근 ${Math.round(stageOptions.windowMs / 1000)}초 ${event.mentions}회 언급`
        );
      }
      if (typeof onStage === "function") {
        try {
          const result = onStage({ ...event, member: state.member, session: state.session, live: state.live });
          if (result && typeof result.catch === "function") {
            result.catch((error) => log(`[clip] 멤버 등장 알림 실패 — ${error && error.message ? error.message : error}`));
          }
        } catch (error) {
          log(`[clip] 멤버 등장 알림 실패 — ${error && error.message ? error.message : error}`);
        }
      }
    }
    // 방금(또는 90초 안에) 무대에 오른 멤버 — 이번 화력 피크·실시간 알림에 [멤버 등장] 태그로 붙입니다.
    const activeStage =
      stageEvents[0] || (state.lastStage && state.lastStageAt && at - state.lastStageAt <= 90 * 1000 ? state.lastStage : null);
    // 방종 요약 스파크라인용 — 방송 전체의 1분 칸 채팅 수.
    if (openAt && typeof store.recordFlow === "function") {
      const offsetSec = Math.max(0, Math.floor((at - openAt) / 1000));
      store.recordFlow(state.session.id, offsetSec, bucket.count);
    }
    const peak = state.detector.push({ at, ...bucket, elapsedSec, keywords });
    let saved = null;
    if (peak) {
      // 감지기가 놓쳤더라도 저장 단계에서 한 번 더 막는다(방송 시작 10분 안쪽 구간은 후보가 아니다).
      const annotated = activeStage ? { ...peak, stageName: activeStage.memberName } : peak;
      saved = store.addPeak(state.session.id, annotated, { warmupSec: warmupSecOf(fireOptions.warmupMs) });
      if (saved) {
        log(`[clip] ⚡ ${state.member.name} ${peak.reason} · +${Math.floor((at - openAt) / 1000)}초`);
      }
    }
    realtimeAlert(state, at, keywords, activeStage);
    return saved;
  }

  /** 멤버 id -> 표시 이름(공식 채널·15명 전부). */
  function memberNameOf(memberId) {
    const found = findMember(memberId);
    return found ? found.name : String(memberId || "");
  }

  /** 구독 서버들의 민감도 목록. */
  function realtimeLevelsFor(memberId, at) {
    if (typeof realtimeLevels === "function") {
      const given = realtimeLevels(memberId, at);
      const list = Array.isArray(given) ? given : given ? [given] : [];
      return [...new Set(list.map(normalizeSensitivity))];
    }
    if (typeof wantsRealtime === "function" && wantsRealtime(memberId)) return [SENSITIVITY_DEFAULT];
    return [];
  }

  /** 생방 중 지금 숫자가 기준을 넘으면 한 번 알린다(같은 방송은 쿨타임 동안 가만히). */
  function realtimeAlert(state, at, keywords = [], stage = null) {
    if (!state.session || !state.stats) return null;
    const levels = realtimeLevelsFor(state.member.id, at);
    if (!levels.length) return null;
    const summary = windowSummary(state.stats.windows, { now: at, windowSec });
    const before = state.session.realtime || {};
    const lastBy = before.byLevel && typeof before.byLevel === "object" ? before.byLevel : {};
    // 예전 모양({lastAt, count} 만 있는 세션)만 공용 lastAt 을 민감도별 쿨타임로 물려받는다.
    const legacyLast = Object.keys(lastBy).length ? 0 : Number(before.lastAt || 0);
    const startedAt = Number(state.session.openAt) || Number(state.stats.startedAt) || 0;

    const hits = [];
    for (const level of levels) {
      const lastAt = Number(lastBy[level] || 0) || legacyLast;
      const hit = checkRealtime(summary, {
        lastAt,
        now: at,
        config: sensitivityConfig(realtimeOptions, level),
        startedAt,
      });
      if (hit) hits.push({ level, hit });
    }
    if (!hits.length) return null;

    const words = cleanKeywords(keywords);
    for (const { level, hit } of hits) {
      store.markRealtime(state.session.id, at, level);
      const event = {
        member: state.member,
        session: state.session,
        live: state.live,
        summary: { ...hit, keywords: words, ...(stage ? { stage: { memberId: stage.memberId, memberName: stage.memberName } } : {}) },
        at,
        sensitivity: level,
      };
      const label = REALTIME_TRIGGER_LABELS[hit.trigger] || hit.trigger || "급등";
      log(
        `[clip] ⚡ 실시간 ${state.member.name} · ${label} · 평소의 ${hit.ratio}배 · 분당 ${hit.perMin}건` +
          (hit.questionShare >= 0.2 ? ` · ? ${Math.round(hit.questionShare * 100)}%` : "") +
          (level !== SENSITIVITY_DEFAULT ? ` · ${level}` : "")
      );
      if (typeof onRealtime === "function") {
        try {
          const result = onRealtime(event);
          if (result && typeof result.catch === "function") {
            result.catch((error) => log(`[clip] 실시간 알림 전송 실패 — ${error && error.message ? error.message : error}`));
          }
        } catch (error) {
          log(`[clip] 실시간 알림 전송 실패 — ${error && error.message ? error.message : error}`);
        }
      }
    }
    return hits[0].hit;
  }

  function onMessages(state, messages) {
    if (!state.bucket) return;
    const bucket = state.bucket;
    for (const message of messages) {
      if (!message) continue;
      bucket.count += 1;
      if (message.kind === "donation") {
        bucket.donations += 1;
        bucket.donationAmount += Number(message.donation) || 0;
        continue;
      }
      if (isLaugh(message.msg)) bucket.laugh += 1;
      if (isQuestion(message.msg)) bucket.question += 1;
      const text = String(message.msg || "").trim();
      if (text && Array.isArray(state.texts)) {
        state.texts.push({ at: now(), text });
        if (state.texts.length > 4000) state.texts.splice(0, state.texts.length - 4000);
      }
      // 🎤 공식 채널 채팅이면 멤버 이름·애칭 언급도 센다(원문은 저장하지 않음).
      if (text && state.stage) state.stage.record(text, now());
    }
  }

  async function connect(state, status) {
    if (state.connecting) return;
    state.connecting = true;
    try {
      const token = await fetchChatAccessToken(status.chatChannelId, { fetchImpl });
      if (!token || !token.accessToken) {
        state.lastError = "chat_token_failed";
        state.retryAt = now() + connectRetryMs;
        log(`[clip] ${state.member.name} 채팅 토큰을 받지 못했어요 — 잠시 뒤 다시`);
        return;
      }
      const session = store.startSession({ member: state.member, live: status, at: now() });
      if (!session) return;
      state.session = session;
      // 예전 규칙으로 남아 있던 방송 시작 직후(10분 안쪽) 피크는 여기서 걷어낸다.
      const dropped = store.prunePeaks(session.id, { warmupSec: warmupSecOf(fireOptions.warmupMs) });
      if (dropped) log(`[clip] ${state.member.name} 방송 시작 10분 안쪽 피크 ${dropped}개 정리`);
      state.detector = createSpikeDetector(fireOptions);
      state.bucket = emptyBucket();
      state.texts = [];
      state.stats = { windows: [], startedAt: now() };
      state.stage = state.member && state.member.concert ? createStageDetector(stageOptions) : null;
      state.lastStage = null;
      state.lastStageAt = 0;
      state.lastError = "";

      state.socket = openChatImpl({
        chatChannelId: status.chatChannelId,
        accessToken: token.accessToken,
        log,
        onMessage: (messages) => onMessages(state, messages),
        onReady: () => log(`[clip] ${state.member.name} 채팅 읽기 시작`),
        onError: (error) => {
          state.lastError = String((error && error.message) || error || "socket_error");
        },
        onClose: () => {
          // 방송은 계속 중인데 소켓만 끊겼다 — 세션은 열어 두고 다음 확인 때 다시 붙는다.
          if (!state.session) return;
          closeChat(state);
          state.session = null;
          state.retryAt = now() + connectRetryMs;
        },
      });

      state.timer = setInterval(() => flush(state), windowSec * 1000);
      if (typeof state.timer.unref === "function") state.timer.unref();
      log(
        `[clip] ${state.member.name} 채팅 연결 — ${status.title || "(제목 없음)"} · ${status.viewers}명 · ${status.chatChannelId}`
      );
    } catch (error) {
      state.lastError = String((error && error.message) || error);
      state.retryAt = now() + connectRetryMs;
    } finally {
      state.connecting = false;
    }
  }

  async function pollOne(state) {
    // 콘서트 시간대가 아니면 공식 채널은 쉬고, 혹시 열려 있던 세션은 닫는다.
    if (!isActive(state)) {
      if (state.session || store.activeSession(state.member.id)) finishSession(state, "concert_over");
      return;
    }
    let status = null;
    try {
      status = await fetchLiveStatus(state.member.channelId, { fetchImpl });
      state.lastError = "";
    } catch (error) {
      state.lastError = String((error && error.message) || error);
      return;
    }
    state.live = status;

    const isLive = status.status === "OPEN" && !!status.chatChannelId;
    if (!isLive) {
      if (state.session || store.activeSession(state.member.id)) finishSession(state, "offline");
      return;
    }
    if (status.liveId) store.setMemberState(state.member.id, { liveId: status.liveId, title: status.title });

    if (!state.session) {
      if (now() < state.retryAt) return;
      await connect(state, status);
      return;
    }
    if (status.liveId && state.session.liveId && status.liveId !== state.session.liveId) {
      finishSession(state, "new_live");
      await connect(state, status);
    }
  }

  /** 지금 한 번 확인한다(수동·시험용). */
  async function tick() {
    if (polling) return;
    polling = true;
    try {
      await Promise.allSettled([...states.values()].map(pollOne));
      polls += 1;
      lastPollAt = now();
      lastPollError = "";
    } catch (error) {
      lastPollError = String((error && error.message) || error);
    } finally {
      polling = false;
    }
  }

  async function pollAll() {
    if (stopped || polling) return;
    await tick();
  }

  function start() {
    if (!stopped) return true;
    if (!members.length) {
      log("[clip] 감시할 멤버가 없어요");
      return false;
    }
    stopped = false;
    log(`[clip] ${activeCount()}명 감시 시작 · ${Math.round(pollMs / 1000)}초마다 확인`);
    tick();
    pollTimer = setInterval(pollAll, pollMs);
    if (typeof pollTimer.unref === "function") pollTimer.unref();
    return true;
  }

  function stop() {
    stopped = true;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    for (const state of states.values()) {
      closeChat(state);
      state.session = null;
    }
  }

  function liveMembers() {
    return [...states.values()]
      .filter((state) => state.session)
      .map((state) => ({
        id: state.member.id,
        name: state.member.name,
        title: state.session.title,
        viewers: Number((state.live && state.live.viewers) || 0),
        peaks: state.detector ? state.detector.state().peaks : 0,
      }));
  }

  /** /live-stats — 방송 중인 멤버의 지금 채팅 화력. 숫자만 세므로 감시 루프에 부담이 없다. */
  function liveStats(at = now()) {
    const rows = [];
    for (const state of states.values()) {
      if (!state.session) continue;
      rows.push(
        liveRow({
          member: state.member,
          live: state.live,
          session: state.session,
          peaks: state.detector ? state.detector.state().peaks : 0,
          windows: state.stats ? state.stats.windows : [],
          now: at,
          windowSec,
        })
      );
    }
    return buildLiveStats({ rows, monitored: activeCount(at), now: at, windowSec });
  }

  function status() {
    const at = now();
    return {
      running: !stopped,
      polling,
      polls,
      lastPollAt,
      lastPollError,
      live: liveMembers(),
      members: [...states.values()]
        .filter((state) => isActive(state, at))
        .map((state) => ({
          id: state.member.id,
          name: state.member.name,
          connected: !!state.session,
          title: (state.session && state.session.title) || (state.live && state.live.title) || "",
          viewers: Number((state.live && state.live.viewers) || 0),
          peaks: state.detector ? state.detector.state().peaks : 0,
          error: state.lastError,
        })),
    };
  }

  /** 한 멤버의 지금 칸을 바로 계산한다(시험·수동 확인용). */
  function flushMember(memberId) {
    const state = states.get(String(memberId));
    return state ? flush(state) : null;
  }

  return {
    start,
    stop,
    pollAll,
    tick,
    status,
    liveMembers,
    liveStats,
    flushMember,
    states,
    config: { pollMs, windowSec, fireOptions, realtimeOptions },
  };
}
