// 디스코드 봇 기동 — DISCORD_TOKEN 이 있을 때만 부른다.
//
//   네트워크가 잠깐 끊겨도 스스로 다시 붙도록 두 겹으로 받쳐 둔다.
//     ① 시작할 때 login 이 실패하면 15초→5분까지 간격을 늘려 가며 계속 다시 시도
//     ② 붙은 뒤에도 2분 넘게 연결이 없으면 클라이언트를 정리하고 새로 로그인
//   토큰이 틀린 경우(401·403)만 다시 시도하지 않는다.
//
// 서버 설정 정리 — 봇을 내보낸 서버에 남은 설정은 붙을 때(ClientReady) 한 번 훑어 지우고,
// 살아 있는 동안 나가면(GuildDelete) 그 자리에서 지운다.
// 서버 변동(참여·추방/이탈·미참여 정리)은 data/events.json 에 남겨 /서버현황 2페이지에 보여 줍니다.
// 처음 붙을 때 이미 들어가 있던 서버는 '이미 알던 서버'로만 적고 참여 기록을 만들지 않습니다.

import { Client, GatewayIntentBits, Events, ActivityType } from "discord.js";
import { handleCommand, memberSuggestions } from "./commands.js";
import { handleDashboardReport, dashboardReportModal, handleReport } from "./report.js";
import { REPLY_BUTTON_PREFIX, REPLY_MODAL_PREFIX, handleReplyButton, handleReplyModal } from "./reply.js";
import { TIMELINE_BUTTON_PREFIX, handleTimelineButton } from "./timeline.js";
import { DASHBOARD_NAME, dashboardMessage, REPORT_BUTTON_ID, REPORT_MODAL_ID } from "./dashboard.js";
import { recordEvent } from "./events.js";
import { maintenanceNoticeEmbed, replyIfUnderMaintenance } from "./maintenance.js";
import { guildCommandDefinitions } from "./pov/command.js";
import { handlePovInteraction, isPovChatCommand, isPovComponentInteraction } from "./pov/handler.js";

export const DEFAULT_PRESENCE = "치지직 하이라이트 감시 중";
/** 상태 메시지를 다시 밀어 주는 주기 — 상위 제어기(presence-control)가 바꾼 문구를 반영한다. */
export const PRESENCE_REFRESH_MS = 60 * 1000;

/**
 * setPresence 에 넣을 활동 payload 하나.
 * activity = { name, type, state? } — 없거나 비면 기본 Watching 문구.
 * 사용자 지정(type 4)은 name 대신 state 에 문구를 넣는다.
 */
export function clipPresencePayload(activity, fallback = DEFAULT_PRESENCE) {
  const name = (activity && String(activity.name || "").trim()) || fallback;
  const type = activity && Number.isInteger(activity.type) ? activity.type : ActivityType.Watching;
  const entry = { name, type };
  if (activity && activity.state) entry.state = String(activity.state);
  return { status: "online", activities: [entry] };
}

/** 로그인 재시도 간격 — 마지막 값(5분)을 계속 쓴다. */
export const LOGIN_RETRY_MS = [15 * 1000, 30 * 1000, 60 * 1000, 120 * 1000, 300 * 1000];
/** 붙은 뒤 이만큼 연결이 없으면 새로 로그인한다. */
export const CONNECTION_GRACE_MS = 2 * 60 * 1000;
/** 연결을 살피는 주기. */
export const CONNECTION_CHECK_MS = 60 * 1000;

const defaultWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const describe = (error) => (error && error.message ? error.message : String(error));

/** n번째 재시도(0부터) 전에 기다릴 시간. */
export function loginRetryDelay(attempt) {
  const i = Math.min(Math.max(Number(attempt) || 0, 0), LOGIN_RETRY_MS.length - 1);
  return LOGIN_RETRY_MS[i];
}

/** 다시 시도해도 결과가 같은 오류(토큰이 틀림·권한 없음). */
export function isFatalLoginError(error) {
  const status = Number((error && (error.status || error.httpStatus)) || 0);
  if (status === 401 || status === 403) return true;
  return /invalid token|tokeninvalid|unauthorized/i.test(describe(error));
}

/** 상태를 남길 곳이 있으면 조용히 적어 둔다(없으면 그냥 넘어감). */
function remember(state, patch) {
  if (!state || typeof state !== "object") return;
  Object.assign(state, patch);
}

/**
 * 봇이 더 이상 들어가 있지 않은 서버의 설정을 지운다.
 * 봇을 내보낸 서버에 설정이 남아 있으면 /서버현황의 설정 수와 실제 참여 서버가 어긋난다.
 * @param {{store: object, guilds: any, log?: Function}} input guilds 는 ready.guilds.cache (키가 길드 id)
 * @returns {string[]} 지운 길드 id
 */
export function pruneOrphanGuilds({ store, guilds, log = () => {} }) {
  const live = guilds && typeof guilds.keys === "function" ? new Set([...guilds.keys()].map(String)) : new Set();
  const removed = [];
  const rows = store && typeof store.guilds === "function" ? store.guilds() : [];
  for (const row of rows) {
    const id = String((row && row.id) || "");
    if (!id || live.has(id)) continue;
    if (!store.removeGuild(id)) continue;
    removed.push(id);
    log(`[clip] 미참여 서버 설정 정리 — 길드 ${id}`);
  }
  // `/봇 공지받기` 만 켜 둔 서버도 함께 정리한다.
  const announcements = store && typeof store.announcements === "function" ? store.announcements() : [];
  for (const ann of announcements) {
    const id = String((ann && ann.guildId) || "");
    if (!id || live.has(id)) continue;
    if (typeof store.removeAnnouncement !== "function" || !store.removeAnnouncement(id)) continue;
    if (!removed.includes(id)) removed.push(id);
    log(`[clip] 미참여 서버 공지 설정 정리 — 길드 ${id}`);
  }
  // 바로 디스크에 남긴다 — 정리하다 다시 시작해도 유령 설정이 되살아나지 않게.
  if (removed.length && typeof store.flush === "function") store.flush();
  return removed;
}

/**
 * 봇이 서버에서 나갔을 때 그 서버 설정을 지운다(discord.js 는 진짜 이탈에만 GuildDelete 를 준다).
 * @returns {boolean} 지웠으면 true
 */
export function forgetGuild({ store, guild, log = () => {} }) {
  const id = String((guild && guild.id) || "");
  if (!id || !store) return false;
  const had = typeof store.guild === "function" ? store.guild(id) : null;
  const removedGuild = had ? Boolean(store.removeGuild(id)) : false;
  const removedAnnouncement =
    typeof store.removeAnnouncement === "function" ? Boolean(store.removeAnnouncement(id)) : false;
  if (!removedGuild && !removedAnnouncement) return false;
  log(`[clip] 서버 이탈로 설정 정리 — 길드 ${id}`);
  if (typeof store.flush === "function") store.flush();
  return true;
}

/**
 * 서버 참여·이탈을 지켜보며 변동 기록을 남긴다.
 *  · ClientReady(onReady): 지금 들어가 있는 서버를 기준선으로만 적는다 — 참여 기록을 만들지 않는다.
 *    대신 이미 나간 서버의 남은 설정을 정리하고 '추방/이탈' 기록을 남긴다.
 *  · onGuildCreate: 기준선에 없던 새 서버만 '참여' 로 남긴다(첫 가동 때 기존 서버 도배 방지).
 *  · onGuildDelete: 살아 있는 동안 나간 서버를 '추방/이탈' 로 남기고 설정을 정리한다.
 */
export function createGuildTracker({ store, log = () => {} } = {}) {
  const known = new Set();
  const names = new Map();
  let readySeen = false;

  function onReady(ready) {
    const cache = ready && ready.guilds && ready.guilds.cache ? ready.guilds.cache : new Map();
    known.clear();
    names.clear();
    for (const [id, guild] of cache) {
      const sid = String(id);
      known.add(sid);
      names.set(sid, String((guild && guild.name) || ""));
    }
    const orphanRows =
      store && typeof store.guilds === "function"
        ? store.guilds().filter((row) => row && row.id && !known.has(String(row.id)))
        : [];
    // `/봇 공지받기` 만 켜 둔 서버도 기록 대상으로 모은다.
    const orphanAnns =
      store && typeof store.announcements === "function" ? store.announcements() : [];
    for (const ann of orphanAnns) {
      const id = String((ann && ann.guildId) || "");
      if (!id || known.has(id) || orphanRows.some((row) => String(row.id) === id)) continue;
      orphanRows.push({ id, guildName: (ann && ann.guildName) || "" });
    }
    const orphans = pruneOrphanGuilds({ store, guilds: cache, log });
    const orphanSet = new Set(orphans.map(String));
    for (const row of orphanRows) {
      const id = String(row.id);
      if (!orphanSet.has(id)) continue;
      recordEvent(store, {
        type: "leave",
        guildId: id,
        guildName: row.guildName || names.get(id) || "",
        actor: "",
        detail: "미참여 서버 정리",
        log,
      });
    }
    readySeen = true;
    return orphans;
  }

  function onCreate(guild) {
    const id = String((guild && guild.id) || "");
    if (!id) return false;
    const name = String((guild && guild.name) || "");
    if (!readySeen || known.has(id)) {
      // 붙기 전(또는 이미 아는 서버)은 기준선에만 더한다 — 가짜 참여 기록을 만들지 않는다.
      known.add(id);
      if (name) names.set(id, name);
      return false;
    }
    known.add(id);
    names.set(id, name);
    recordEvent(store, {
      type: "join",
      guildId: id,
      guildName: name,
      actor: "",
      detail: "봇 초대",
      log,
    });
    return true;
  }

  function onDelete(guild) {
    const id = String((guild && guild.id) || "");
    if (!id) return false;
    const name = String((guild && guild.name) || names.get(id) || "");
    try {
      forgetGuild({ store, guild, log });
    } catch (error) {
      log(`[discord] 서버 이탈 정리 실패 — ${describe(error)}`);
    }
    if (!readySeen || !known.has(id)) return false;
    known.delete(id);
    names.delete(id);
    recordEvent(store, {
      type: "leave",
      guildId: id,
      guildName: name,
      actor: "",
      detail: "봇이 서버에서 나갔어요",
      log,
    });
    return true;
  }

  return { onReady, onCreate, onDelete, isReady: () => readySeen, knownGuilds: known };
}

/**
 * 봇을 켠다. 로그인은 기다리지 않고 뒤에서 계속 시도한다 — 수집·다시보기·상태 서버는
 * 디스코드와 상관없이 먼저 돌아야 하기 때문이다.
 * @returns {Client}
 */
export function startDiscordBot({
  store,
  collector,
  config,
  log = () => {},
  state = null,
  wait = defaultWait,
  checkMs = CONNECTION_CHECK_MS,
  graceMs = CONNECTION_GRACE_MS,
  presenceProvider = null,
  presenceRefreshMs = PRESENCE_REFRESH_MS,
  maintenance = null,
  env = process.env,
}) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const token = config.discordToken;
  const guildTracker = createGuildTracker({ store, log });
  let presenceTimer = null;
  let presenceKey = "";

  /** 지금 상태 메시지 — presenceProvider 가 준 활동이 있으면 그것, 없으면 기본 문구. */
  function applyPresence(force = false) {
    try {
      if (!client.user) return null;
      let activity = null;
      if (typeof presenceProvider === "function") {
        try {
          activity = presenceProvider();
        } catch (e) {
          activity = null;
        }
      }
      const payload = clipPresencePayload(activity);
      const key = JSON.stringify(payload.activities);
      if (!force && key === presenceKey) return payload;
      presenceKey = key;
      client.user.setPresence(payload);
      return payload;
    } catch (e) {
      // 상태 문구는 없어도 그만.
      return null;
    }
  }
  client.refreshPresence = () => applyPresence(false);

  client.once(Events.ClientReady, async (ready) => {
    log(`[discord] 로그인 — ${ready.user.tag} · 서버 ${ready.guilds.cache.size}곳`);
    remember(state, { connected: true, readyAt: Date.now(), userTag: ready.user.tag, guilds: ready.guilds.cache.size });
    applyPresence(true);
    if (typeof presenceProvider === "function" && !presenceTimer) {
      presenceTimer = setInterval(() => {
        if (client.isReady && client.isReady()) applyPresence(false);
      }, Math.max(1000, Number(presenceRefreshMs) || PRESENCE_REFRESH_MS));
      if (typeof presenceTimer.unref === "function") presenceTimer.unref();
    }
    let orphans = [];
    try {
      orphans = guildTracker.onReady(ready);
    } catch (error) {
      log(`[discord] 서버 기준선을 적지 못했어요 — ${describe(error)}`);
    }
    if (orphans.length) remember(state, { prunedGuilds: orphans.length });
    await registerCommands(ready, log, env);
  });

  client.on(Events.GuildDelete, (guild) => {
    try {
      guildTracker.onDelete(guild);
    } catch (error) {
      log(`[discord] 서버 이탈 정리 실패 — ${describe(error)}`);
    }
  });

  client.on(Events.GuildCreate, async (guild) => {
    try {
      guildTracker.onCreate(guild);
    } catch (error) {
      log(`[discord] 서버 참여를 기록하지 못했어요 — ${describe(error)}`);
    }
    try {
      await guild.commands.set(guildCommandDefinitions(guild.id, env));
      log(`[discord] ${guild.name} 명령어 등록`);
    } catch (error) {
      log(`[discord] ${guild.name} 명령어 등록 실패 — ${describe(error)}`);
    }
  });

  client.on(Events.ShardDisconnect, (event) => {
    remember(state, { connected: false });
    log(`[discord] 연결이 끊겼어요 — ${event && event.code ? event.code : "-"} · 다시 붙어 볼게요`);
  });
  client.on(Events.ShardReconnecting, () => log("[discord] 다시 연결하는 중이에요"));
  client.on(Events.ShardResume, (_shard, replayed) =>
    log(`[discord] 연결을 되찾았어요${replayed ? ` (놓친 이벤트 ${replayed}건 다시 받음)` : ""}`)
  );

  client.on(Events.InteractionCreate, async (interaction) => {
    // /다른시점 — 버튼·선택 상자·입력 창 (식별자는 모두 pov: 로 시작)
    if (isPovComponentInteraction(interaction)) {
      try {
        await handlePovInteraction({ interaction, env });
      } catch (error) {
        log(`[discord] 다른시점 처리 실패 — ${describe(error)}`);
        if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
          await interaction
            .reply({ content: "처리하다 문제가 생겼어요. 잠시 뒤 다시 불러 주세요.", ephemeral: true })
            .catch(() => {});
        }
      }
      return;
    }
    // [📩 개발자에게 제보하기] 버튼 → 제보 입력창 / 제보 카드의 [💬 답변하기] 버튼 → 답변 입력창
    if (interaction.isButton && interaction.isButton()) {
      if (interaction.customId.startsWith(`${REPLY_BUTTON_PREFIX}:`)) {
        try {
          await handleReplyButton({ interaction, log });
        } catch (error) {
          log(`[discord] 제보 답변 입력창을 열지 못했어요 — ${describe(error)}`);
          if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
            await interaction.reply({ content: "답변을 시작하지 못했어요. 잠시 뒤 다시 눌러 주세요.", ephemeral: true }).catch(() => {});
          }
        }
        return;
      }
    // [📋 타임라인 복사] 버튼 → 방종 요약 타임라인 코드 블록(ephemeral)
      if (interaction.customId.startsWith(`${TIMELINE_BUTTON_PREFIX}:`)) {
        try {
          await handleTimelineButton({ interaction, store, log });
        } catch (error) {
          log(`[discord] 타임라인을 만들지 못했어요 — ${describe(error)}`);
          if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
            await interaction
              .reply({ content: "타임라인을 만들지 못했어요. 잠시 뒤 다시 눌러 주세요.", ephemeral: true })
              .catch(() => {});
          }
        }
        return;
      }
      if (interaction.customId === REPORT_BUTTON_ID) {
        // 점검 중(`제보` 잠금)이면 제보 입력창 대신 안내 임베드만 띄운다.
        if (maintenance) {
          let lock = null;
          try {
            lock = await maintenance.lockFor({ name: "제보" });
          } catch (error) {
            log(`[maintenance] 확인 실패 — ${describe(error)}`);
          }
          if (lock) {
            await interaction.reply({ embeds: [maintenanceNoticeEmbed(lock)], ephemeral: true }).catch(() => {});
            return;
          }
        }
        try {
          await interaction.showModal(dashboardReportModal());
        } catch (error) {
          log(`[discord] 제보 입력창을 열지 못했어요 — ${describe(error)}`);
        }
        return;
      }
      return;
    }

    // 제보 답변 입력창 제출 → 제보한 사람에게 DM 답장
    if (interaction.isModalSubmit && interaction.isModalSubmit() && interaction.customId.startsWith(`${REPLY_MODAL_PREFIX}:`)) {
      try {
        await handleReplyModal({ interaction, log });
      } catch (error) {
        log(`[discord] 제보 답변 실패 — ${describe(error)}`);
        if (interaction.isRepliable() && !interaction.replied) {
          await interaction.reply({ content: "답변을 보내지 못했어요. 잠시 뒤 다시 시도해 주세요.", ephemeral: true }).catch(() => {});
        }
      }
      return;
    }

    // 제보 입력창 제출 → 노션 표·운영자 채널
    if (interaction.isModalSubmit && interaction.isModalSubmit() && interaction.customId === REPORT_MODAL_ID) {
      if (maintenance) {
        let lock = null;
        try {
          lock = await maintenance.lockFor({ name: "제보" });
        } catch (error) {
          log(`[maintenance] 확인 실패 — ${describe(error)}`);
        }
        if (lock) {
          await interaction.reply({ embeds: [maintenanceNoticeEmbed(lock)], ephemeral: true }).catch(() => {});
          return;
        }
      }
      try {
        await handleDashboardReport({ interaction, config, log });
      } catch (error) {
        log(`[discord] 제보 처리 실패 — ${describe(error)}`);
        if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
          await interaction.reply({ content: "제보를 보내지 못했어요. 잠시 뒤 다시 시도해 주세요.", ephemeral: true }).catch(() => {});
        }
      }
      return;
    }

    if (interaction.isAutocomplete()) {
      if (interaction.commandName !== "하이라이트") return;
      try {
        const focused = interaction.options.getFocused(true);
        const choices = focused.name === "멤버" ? memberSuggestions(focused.value) : [];
        await interaction.respond(choices.slice(0, 25));
      } catch (e) {
        // 자동완성은 실패해도 그만.
      }
      return;
    }
    if (!interaction.isChatInputCommand()) return;
    // 점검 모드 — 개인 봇(tabi-my-bot) `/점검모드` 에 잠긴 커맨드는 실제 처리 전에 안내 임베드로 답한다.
    if (await replyIfUnderMaintenance({ interaction, maintenance, log })) return;
    if (isPovChatCommand(interaction)) {
      try {
        await handlePovInteraction({ interaction, env });
      } catch (error) {
        log(`[discord] 다른시점 처리 실패 — ${describe(error)}`);
        if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
          await interaction
            .reply({ content: "처리하다 문제가 생겼어요. 잠시 뒤 다시 불러 주세요.", ephemeral: true })
            .catch(() => {});
        }
      }
      return;
    }
    if (interaction.commandName === DASHBOARD_NAME) {
      try {
        await interaction.deferReply();
        const memory = process.memoryUsage();
        const message = dashboardMessage({
          status: collector.status(),
          memory: {
            rssMb: Number((memory.rss / 1048576).toFixed(1)),
            heapUsedMb: Number((memory.heapUsed / 1048576).toFixed(1)),
          },
          uptimeSec: Math.round(process.uptime()),
          discord: Boolean(client.isReady && client.isReady()),
          stats: store.stats(),
          guilds: store.guilds().length,
          now: Date.now(),
          limitMb: config.memoryLimitMb,
          pollMs: config.pollMs,
        });
        await interaction.editReply(message);
      } catch (error) {
        log(`[discord] 대시보드를 만들지 못했어요 — ${describe(error)}`);
        if (interaction.isRepliable() && !interaction.replied) {
          await interaction.reply({ content: "지금 상태를 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.", ephemeral: true }).catch(() => {});
        }
      }
      return;
    }
    if (interaction.commandName === "제보") {
      try {
        await handleReport({ interaction, config, log });
      } catch (error) {
        log(`[discord] 제보 처리 실패 — ${describe(error)}`);
        if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
          await interaction
            .reply({ content: "제보를 보내지 못했어요. 잠시 뒤 다시 시도해 주세요.", ephemeral: true })
            .catch(() => {});
        }
      }
      return;
    }
    if (interaction.commandName !== "하이라이트" && interaction.commandName !== "봇") return;
    try {
      await handleCommand({ interaction, store, collector, log });
    } catch (error) {
      log(`[discord] 명령 처리 실패 — ${describe(error)}`);
      if (interaction.isRepliable() && !interaction.replied) {
        await interaction
          .reply({ content: "처리하다 문제가 생겼어요. 잠시 뒤 다시 불러 주세요.", ephemeral: true })
          .catch(() => {});
      }
    }
  });

  client.on(Events.Error, (error) => {
    remember(state, { lastError: describe(error) });
    log(`[discord] 오류 — ${describe(error)}`);
  });

  const connect = async () => {
    const ok = await loginUntilReady({ client, token, log, wait, state });
    if (ok) return;
    log("[discord] 디스코드에 붙지 못했어요 — 수집·다시보기·상태 서버만 돌아가요");
  };
  void connect();

  const down = { since: 0 };
  const tick = () => {
    void checkConnection({ client, token, log, wait, state, down, graceMs }).catch((error) => {
      log(`[discord] 연결 확인 중 오류 — ${describe(error)}`);
    });
  };
  const timer = setInterval(tick, checkMs);
  if (typeof timer.unref === "function") timer.unref();

  return client;
}

/**
 * 로그인이 될 때까지 다시 시도한다. 토큰이 틀리면 한 번에 그친다.
 * @returns {Promise<boolean>} 붙었으면 true
 */
export async function loginUntilReady({ client, token, log = () => {}, wait = defaultWait, state = null, attempts = Infinity, now = Date.now }) {
  const total = Number.isFinite(attempts) ? Math.max(1, Math.floor(attempts)) : Infinity;
  for (let attempt = 0; attempt < total; attempt += 1) {
    remember(state, { loginAttempts: (Number(state && state.loginAttempts) || 0) + 1 });
    try {
      await client.login(token);
      remember(state, { connected: true, lastLoginAt: now(), lastLoginError: "" });
      return true;
    } catch (error) {
      const message = describe(error);
      remember(state, { connected: false, lastLoginError: message });
      if (isFatalLoginError(error)) {
        log(`[discord] 토큰이 올바르지 않아 다시 시도하지 않아요 — ${message}`);
        return false;
      }
      if (attempt + 1 >= total) {
        log(`[discord] 로그인하지 못했어요 — ${message}`);
        return false;
      }
      log(`[discord] 로그인하지 못했어요 — ${message} · ${Math.round(loginRetryDelay(attempt) / 1000)}초 뒤 다시 시도`);
      await wait(loginRetryDelay(attempt));
    }
  }
  return false;
}

/**
 * 연결이 살아 있는지 살피고, 오래 끊겨 있으면 새로 로그인한다.
 * @returns {Promise<"ready"|"grace"|"reconnecting"|"reconnected"|"failed">}
 */
export async function checkConnection({
  client,
  token,
  log = () => {},
  wait = defaultWait,
  state = null,
  down = { since: 0 },
  now = Date.now,
  graceMs = CONNECTION_GRACE_MS,
}) {
  const ready = Boolean(client && typeof client.isReady === "function" && client.isReady());
  if (ready) {
    down.since = 0;
    remember(state, { connected: true });
    return "ready";
  }
  remember(state, { connected: false });
  if (!down.since) {
    down.since = now();
    return "grace";
  }
  if (now() - down.since < graceMs) return "grace";
  if (down.reconnecting) return "reconnecting";

  down.reconnecting = true;
  try {
    log(`[discord] ${Math.round((now() - down.since) / 1000)}초째 연결이 없어 다시 로그인해 볼게요`);
    try {
      client.destroy();
    } catch (e) {
      // 이미 정리됐으면 그만.
    }
    const ok = await loginUntilReady({ client, token, log, wait, state, attempts: 1, now });
    if (ok) down.since = 0;
    return ok ? "reconnected" : "failed";
  } finally {
    down.reconnecting = false;
  }
}

/** 서버마다 명령어를 바로 등록한다(전역 등록은 반영까지 한 시간쯤 걸리고, 서버 명령과 이름이 겹쳐 목록에 두 번 보인다). */
export async function registerCommands(client, log = () => {}, env = process.env) {
  for (const guild of client.guilds.cache.values()) {
    try {
      await guild.commands.set(guildCommandDefinitions(guild.id, env));
      log(`[discord] ${guild.name} 명령어 등록`);
    } catch (error) {
      log(`[discord] ${guild.name} 명령어 등록 실패 — ${describe(error)}`);
    }
  }
}
