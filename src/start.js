// 클립봇 한 벌을 켜는 함수. index.js(단독 실행)와 개인 봇 컨테이너의 병합 진입점이 같이 쓴다.
//  ① 15명 방송 상태 감시 + 방송 중인 멤버만 채팅 수집 (collector)
//  ② 생방 중 채팅이 터지면 디스코드로 바로 (realtime)
//  ③ 끝난 방송에 다시보기 붙이기 (backfill)
//  ④ DISCORD_TOKEN(또는 CLIP_BOT_TOKEN) 이 있으면 디스코드 봇도 함께 (없으면 ①·②·③·HTTP 만 돈다)
//  ⑤ 상태 서버 (http) — POST /broadcast 로 구독 서버 전체 공지를 받는다
//
// stop() 은 프로세스를 끝내지 않는다 — 같은 프로세스에서 다른 봇이 돌고 있어도 그쪽은 그대로 둔다.

import { createConfig } from "./config.js";
import { createStore } from "./store.js";
import { createCollector } from "./collector.js";
import { createHttpServer } from "./http.js";
import { runBackfill } from "./backfill.js";
import { notifySession, runDigestForGuild, notifyRealtime, notifyStage, guildWantsMember } from "./notify.js";
import { linkSessionMessages, linkFinished } from "./vodlink.js";
import { modeSendsDigest, modeSendsRealtime } from "./modes.js";
import { startDiscordBot } from "./discord.js";
import { kstDate, kstHour } from "./util.js";
import { isQuietAt } from "./quiet.js";
import { createMaintenanceClient } from "./maintenance.js";

const defaultLog = (...args) => console.log(new Date().toISOString(), ...args);

export function startClipBot({ env = process.env, log = defaultLog, fetchImpl, openChatImpl, presenceProvider = null } = {}) {
  const config = createConfig(env);
  const store = createStore({ dir: config.dataDir, log });
  let client = null;
  // 디스코드 연결 상태 — 끊겨도 스스로 다시 붙고, 그동안 무엇이 막혔는지 /health 에 남긴다.
  const botState = { connected: false, loginAttempts: 0, lastLoginAt: 0, lastLoginError: "", userTag: "" };
  const botStatus = () => ({
    connected: Boolean(client && client.isReady && client.isReady()),
    loginAttempts: Number(botState.loginAttempts) || 0,
    lastLoginAt: Number(botState.lastLoginAt) || 0,
    lastLoginError: botState.lastLoginError || "",
    userTag: botState.userTag || "",
  });

  const collector = createCollector({
    store,
    config,
    log,
    // 테스트에서 진짜 치지직을 부르지 않게 갈아 끼울 수 있다.
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(openChatImpl ? { openChatImpl } : {}),
    // 실시간 알림을 구독한 서버들의 민감도 목록 — 방해금지 시간대의 서버는 여기서 먼저 뺀다.
    realtimeLevels: (memberId, at) =>
      store
        .guilds()
        .filter(
          (guild) => modeSendsRealtime(guild.mode) && guildWantsMember(guild, memberId) && !isQuietAt(guild, at)
        )
        .map((guild) => guild.sensitivity),
    onRealtime: (event) => {
      if (!client) return null;
      return notifyRealtime({ client, store, event, log }).then((sent) => {
        if (sent) log(`[clip] 실시간 알림 ${event.member.name} → ${sent}곳`);
        return sent;
      });
    },
    // 🎤 콘서트 무대·멤버 등장 — 세션 타임라인에는 항상 태그로 남고,
    // STAGE_ALERT_CHANNEL_ID 를 정해 둔 개인/테스트 채널에만 조용히 알림을 보낸다(공개 서버 전체로 안 보냄).
    onStage: (event) => {
      const channelId = config.stage && config.stage.alertChannelId;
      if (!client || !channelId) return null;
      return notifyStage({ client, event, channelId, log }).then((sent) => {
        if (sent) log(`[clip] 🎤 멤버 등장 알림 ${event.memberName} → 개인 채널`);
        return sent;
      });
    },
  });

  const startedAt = Date.now();

  // 점검 모드 — 개인 봇(tabi-my-bot) `/점검모드` 잠금을 이 봇 커맨드에도 적용한다(15초 캐시·1.5초 타임아웃·실패 시 통과).
  const maintenance = createMaintenanceClient({
    url: config.maintenance.url,
    ttlMs: config.maintenance.ttlMs,
    timeoutMs: config.maintenance.timeoutMs,
    log,
    ...(fetchImpl ? { fetchImpl } : {}),
  });

  const ctx = {
    store,
    collector,
    config,
    startedAt,
    log,
    // POST /broadcast 가 공지를 보낼 때 쓴다(디스코드가 아직 안 붙었으면 null).
    getClient: () => client,
    discordReady: () => botStatus().connected,
    discordStatus: botStatus,
  };
  const server = createHttpServer(ctx);
  server.on("error", (error) => log(`[http] 서버 오류 — ${error && error.message ? error.message : error}`));
  server.listen(config.port, config.host, () => {
    log(`[http] 상태 서버 — http://${config.host}:${config.port}`);
  });

  log(
    `[clip] 데이터 폴더 ${store.dir} · 감시 ${config.members.length}명 · ${Math.round(config.pollMs / 1000)}초마다 확인`
  );
  collector.start();

  let backfilling = false;
  let linking = false;

  /**
   * 다시보기가 붙은 방송의 알림 메시지에 [🎬 시점 바로 열기] 버튼을 단다.
   * 실패한 메시지는 표시를 남기지 않아 다음 차례(5분 뒤)에 한 번 더 시도한다.
   */
  async function linkTick() {
    if (!client || linking) return;
    linking = true;
    try {
      const pending = typeof store.vodLinkPending === "function" ? store.vodLinkPending({ limit: 3 }) : [];
      for (const session of pending) {
        const result = await linkSessionMessages({ client, session, log });
        if (result.patched) {
          log(
            `[clip] 🎬 다시보기 시점 버튼 ${session.memberName} · ${result.patched}개 새로` +
              (result.failed ? ` · 실패 ${result.failed}` : "")
          );
        }
        if (linkFinished(result)) store.markVodLinked(session.id);
      }
    } catch (error) {
      log(`[clip] 다시보기 시점 버튼 중 오류 — ${error && error.message ? error.message : error}`);
    } finally {
      linking = false;
    }
  }

  async function backfillTick() {
    if (backfilling) return;
    backfilling = true;
    try {
      const result = await runBackfill({ store, log });
      if (result.filled.length) {
        log(`[clip] 다시보기 연결 ${result.filled.length}건`);
        if (client) {
          for (const item of result.filled) {
            const sent = await notifySession({ client, store, session: item.session, top: config.topPeaks, log });
            if (sent) log(`[clip] 하이라이트 전송 ${item.session.memberName} → ${sent}곳`);
          }
        }
      }
      // 방금 붙은 방송과, 지난번에 못 단 방송의 알림 메시지에 시점 버튼을 단다.
      await linkTick();
    } catch (error) {
      log(`[clip] 다시보기 정리 중 오류 — ${error && error.message ? error.message : error}`);
    } finally {
      backfilling = false;
    }
  }

  const backfillStart = setTimeout(backfillTick, 30 * 1000);
  if (typeof backfillStart.unref === "function") backfillStart.unref();
  const backfillTimer = setInterval(backfillTick, config.backfillEveryMs);
  if (typeof backfillTimer.unref === "function") backfillTimer.unref();

  let digestRunning = false;
  async function digestTick() {
    if (!client || digestRunning) return;
    const now = Date.now();
    if (kstHour(now) < config.digestHour) return;
    const today = kstDate(now);
    digestRunning = true;
    try {
      for (const guild of store.guilds()) {
        if (!modeSendsDigest(guild.mode)) continue;
        if (guild.digestDate === today) continue;
        const sent = await runDigestForGuild({ client, store, guild, now, top: 3, log });
        log(`[clip] 아침 요약 — ${guild.id} · ${sent}건`);
      }
    } catch (error) {
      log(`[clip] 아침 요약 중 오류 — ${error && error.message ? error.message : error}`);
    } finally {
      digestRunning = false;
    }
  }

  const digestTimer = setInterval(digestTick, 60 * 1000);
  if (typeof digestTimer.unref === "function") digestTimer.unref();

  const beatTimer = setInterval(() => {
    const memory = process.memoryUsage();
    const status = collector.status();
    log(
      `[clip] 살아 있음 · 방송 ${status.live.length}명 · 저장된 방송 ${store.stats().sessions}개 · 메모리 ${(
        memory.rss / 1048576
      ).toFixed(1)}MB`
    );
  }, 10 * 60 * 1000);
  if (typeof beatTimer.unref === "function") beatTimer.unref();

  if (config.discordToken) {
    try {
      // 로그인은 뒤에서 계속 시도한다 — 네트워크가 끊겨도 수집·상태 서버는 먼저 돌아간다.
      client = startDiscordBot({ store, collector, config, log, state: botState, presenceProvider, maintenance });
    } catch (error) {
      client = null;
      log(`[discord] 봇을 켜지 못했어요 — ${error && error.message ? error.message : error}`);
      log("[discord] 수집·다시보기·상태 서버는 그대로 돌아가요");
    }
  } else {
    log("[discord] DISCORD_TOKEN 이 없어서 수집만 돌아요 — 토큰을 넣으면 봇도 함께 켜져요");
  }

  let closing = false;
  /** 이 클립봇만 조용히 내린다. 프로세스는 그대로 살아 있다. */
  function stop() {
    if (closing) return Promise.resolve();
    closing = true;
    try {
      collector.stop();
    } catch (e) {
      // 이미 멈췄으면 그만.
    }
    try {
      store.flush({ force: true });
    } catch (e) {
      // 디스크가 막혔으면 그만.
    }
    clearTimeout(backfillStart);
    clearInterval(backfillTimer);
    clearInterval(digestTimer);
    clearInterval(beatTimer);
    try {
      if (client) client.destroy();
    } catch (e) {
      // 이미 끊겼으면 그만.
    }
    if (!server.listening) return Promise.resolve();
    return new Promise((resolve) => {
      server.close(() => resolve());
      setTimeout(resolve, 2500);
    });
  }

  /** 상태 메시지를 지금 바로 다시 계산해 반영한다(presence-control 이 바뀐 설정을 알렸을 때). */
  function refreshPresence() {
    try {
      if (client && typeof client.refreshPresence === "function") return client.refreshPresence();
    } catch (e) {
      // 상태 메시지는 없어도 그만.
    }
    return null;
  }

  return { config, store, collector, server, startedAt, status: botStatus, stop, refreshPresence };
}
