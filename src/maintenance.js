// 점검 모드 — 개인 봇(tabi-my-bot) `/점검모드` 잠금을 이 봇의 커맨드에도 적용합니다.
//
// 잠금 설정은 tabi-my-bot 의 `GET /api/maintenance` 가 돌려준다.
//   { ok, all, locked: { "<기능이름>": { message, since } },      ← 전체 봇 대상(기존 형식)
//     bots: { all: {...}, panda: {...}, stelnote: {...}, clip: {...} },  ← 봇별
//     features, updatedAt }
//   · 이 봇은 `clip` — 전체 봇(all) 잠금과 자동클립 수집 전용(clip) 잠금만 보고
//     개인 봇(panda)·스텔노트 알림(stelnote) 전용 잠금은 무시합니다.
//   · 이름은 `하이라이트`, `하이라이트 설정`, `봇 공지받기`, `대시보드`, `제보` … 또는 `전체`
//   · 15초 TTL 캐시 · 1.5초 타임아웃 · 실패하면 잠금이 없는 것으로 보고 명령을 그대로 실행합니다(fail-open).

export const DEFAULT_MAINTENANCE_URL = "https://tabi-my-bot.stelnote.workers.dev/api/maintenance";
export const MAINTENANCE_TIMEOUT_MS = 1500;
export const MAINTENANCE_TTL_MS = 15000;
export const MAINTENANCE_ALL = "전체";
export const MAINTENANCE_MESSAGE_MAX = 200;
export const DEFAULT_MAINTENANCE_MESSAGE = "지금은 점검 중이에요. 잠시 뒤 다시 이용해 주세요.";
export const MAINTENANCE_COLOR = 0xfee75c;
// 이 봇의 점검 범위 아이디. 개인 봇 `/점검모드` 의 `대상봇` choices 와 같은 값이다.
export const MAINTENANCE_BOT_ID = "clip";
const BOT_SCOPE_PREFIXES = ["panda", "stelnote", "clip"];

// 잠금 이름을 비교할 때 '/'·공백·대소문자 차이를 없앱니다.
export function maintenanceKey(value) {
  return String(value == null ? "" : value)
    .trim()
    .replace(/^\/+/, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

// 영어로 적어도 걸리게 — `tabi-my-bot` 의 normalizeFeatureName 과 같은 뜻의 별칭.
const KEY_ALIASES = {
  all: "전체",
  모두: "전체",
  "*": "전체",
  dashboard: "대시보드",
  report: "제보",
  highlight: "하이라이트",
  highlights: "하이라이트",
  announce: "봇공지받기",
  announcement: "봇공지받기",
};

export function canonicalMaintenanceKey(value) {
  const key = maintenanceKey(value);
  return KEY_ALIASES[key] || key;
}

function cleanMessage(value) {
  const text = String(value == null ? "" : value)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAINTENANCE_MESSAGE_MAX);
  return text || DEFAULT_MAINTENANCE_MESSAGE;
}

function splitScopedName(rawName) {
  const raw = String(rawName == null ? "" : rawName).trim();
  const i = raw.indexOf(":");
  if (i > 0) {
    const prefix = raw.slice(0, i).trim().toLowerCase();
    if (BOT_SCOPE_PREFIXES.includes(prefix) || prefix === "all") {
      return { scope: prefix, name: raw.slice(i + 1).trim() };
    }
  }
  return { scope: "all", name: raw };
}

/**
 * API 응답을 안전한 모양으로 — 망가졌으면 빈 잠금.
 * 이 봇(botId)에 해당하는 잠금만 남깁니다: 전체 봇(all) 잠금 + 이 봇 전용 잠금.
 * 다른 봇(panda·stelnote) 전용 잠금은 버립니다. 예전 모양(locked 만 있는 응답)은 전부 전체 봇 대상으로 읽습니다.
 */
export function normalizeMaintenanceState(raw, botId = MAINTENANCE_BOT_ID) {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  }
  const self = String(botId || MAINTENANCE_BOT_ID).trim().toLowerCase();
  const locked = {};
  const addEntries = (map, mapScope = "all") => {
    if (!map || typeof map !== "object") return;
    for (const [rawName, entry] of Object.entries(map)) {
      const split = splitScopedName(rawName);
      const item = entry && typeof entry === "object" ? entry : {};
      const itemBot = typeof item.bot === "string" ? item.bot.trim().toLowerCase() : "";
      let scope = split.scope;
      if (scope === "all" && mapScope !== "all") scope = mapScope;
      if (itemBot && (BOT_SCOPE_PREFIXES.includes(itemBot) || itemBot === "all")) scope = itemBot;
      if (scope !== "all" && scope !== self) continue;
      const key = canonicalMaintenanceKey(split.name);
      if (!key) continue;
      const feature = String(split.name).replace(/^\/+/, "").trim();
      const prev = locked[key];
      // 이 봇 전용 잠금이 전체 봇 잠금보다 먼저(더 좁게) 걸린다.
      if (prev && prev.bot !== "all" && scope === "all") continue;
      locked[key] = {
        feature: key === maintenanceKey(MAINTENANCE_ALL) ? MAINTENANCE_ALL : feature || key,
        message: cleanMessage(item.message),
        since: Number(item.since) || 0,
        bot: scope,
      };
    }
  };
  const bots = value && typeof value === "object" && value.bots && typeof value.bots === "object" ? value.bots : null;
  if (bots) {
    addEntries(bots.all, "all");
    addEntries(bots[self], self);
  } else if (value && typeof value === "object") {
    addEntries(value.locked, "all");
  }
  if (value && value.all === true && !locked[maintenanceKey(MAINTENANCE_ALL)]) {
    locked[maintenanceKey(MAINTENANCE_ALL)] = {
      feature: MAINTENANCE_ALL,
      message: cleanMessage(value.message),
      since: Number(value.updatedAt) || 0,
      bot: "all",
    };
  }
  return { locked };
}

/**
 * 이 커맨드에 걸린 잠금 — 없으면 null.
 * 더 좁은 이름(`하이라이트 설정`)이 넓은 이름(`하이라이트`)보다, 둘 다 `전체`보다 먼저 걸립니다.
 * @param {{locked?: object}} state normalizeMaintenanceState 결과
 * @param {{name?: string, sub?: string}} query 커맨드 이름과 서브커맨드 이름
 */
export function findMaintenanceLock(state, { name = "", sub = "" } = {}) {
  const locked = (state && state.locked) || {};
  const base = String(name || "").replace(/^\/+/, "").trim();
  const child = String(sub || "").trim();
  if (!base) return null;
  const command = child ? `${base} ${child}` : base;
  const keys = [];
  if (child) {
    keys.push(maintenanceKey(`${base} ${child}`), maintenanceKey(`${base}${child}`));
    if (maintenanceKey(child) === "공지받기") keys.push("봇공지받기");
  }
  keys.push(maintenanceKey(base));
  for (const key of keys) {
    const hit = key ? locked[key] : null;
    if (hit) return { feature: hit.feature || key, command, message: hit.message, since: hit.since, bot: hit.bot || "all" };
  }
  const all = locked[maintenanceKey(MAINTENANCE_ALL)];
  if (all) return { feature: MAINTENANCE_ALL, command, message: all.message, since: all.since, bot: all.bot || "all" };
  return null;
}

/** 잠긴 커맨드에 돌려주는 안내 임베드 — 오류가 아니라 점검 안내로 보입니다. */
export function maintenanceNoticeEmbed(lock) {
  const l = lock || {};
  const feature = l.feature || MAINTENANCE_ALL;
  const scope = feature === MAINTENANCE_ALL ? "전체 기능" : `/${feature}`;
  return {
    title: "🛠️ 잠시 점검 중이에요",
    color: MAINTENANCE_COLOR,
    description: l.message || DEFAULT_MAINTENANCE_MESSAGE,
    fields: [{ name: "점검 범위", value: `\`${scope}\` — 잠시 후 다시 시도해 주세요.`, inline: false }],
    footer: { text: "점검 모드 · 자동클립 수집 · 비공식" },
  };
}

/** 상호작용에서 잠금을 찾을 커맨드 이름과 서브커맨드 이름을 꺼낸다. */
export function commandQueryOf(interaction) {
  const name = String((interaction && interaction.commandName) || "");
  let sub = "";
  const options = interaction && interaction.options;
  if (options) {
    if (typeof options.getSubcommand === "function") {
      try {
        sub = String(options.getSubcommand(false) || "");
      } catch {
        sub = "";
      }
    }
    if (!sub && Array.isArray(options.data) && options.data[0] && options.data[0].type === 1) {
      sub = String(options.data[0].name || "");
    }
  }
  return { name, sub };
}

/**
 * 잠금 설정을 읽어 오는 클라이언트. 15초 동안은 같은 답을 다시 씁니다.
 * @param {{url?: string, fetchImpl?: Function, ttlMs?: number, timeoutMs?: number, now?: Function, log?: Function}} options
 */
export function createMaintenanceClient({
  url = DEFAULT_MAINTENANCE_URL,
  fetchImpl = fetch,
  ttlMs = MAINTENANCE_TTL_MS,
  timeoutMs = MAINTENANCE_TIMEOUT_MS,
  now = Date.now,
  log = () => {},
} = {}) {
  let cached = null; // { at, state } — state 가 null 이면 조회 실패(fail-open)
  let inflight = null;

  async function load() {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => {
          try {
            controller.abort();
          } catch {
            // 이미 끝났으면 그만.
          }
        }, Math.max(1, Number(timeoutMs) || MAINTENANCE_TIMEOUT_MS))
      : null;
    try {
      const res = await fetchImpl(url, {
        headers: { accept: "application/json" },
        signal: controller ? controller.signal : undefined,
      });
      if (!res || !res.ok) return null;
      return normalizeMaintenanceState(await res.json());
    } catch (error) {
      log(`[maintenance] 설정을 읽지 못했어요 — ${error && error.message ? error.message : error}`);
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function state() {
    const at = now();
    if (cached && at - cached.at < ttlMs && at >= cached.at) return cached.state;
    if (!inflight) {
      inflight = load()
        .then((result) => {
          cached = { at: now(), state: result };
          return result;
        })
        .finally(() => {
          inflight = null;
        });
    }
    return inflight;
  }

  return {
    url,
    async lockFor(query) {
      const st = await state();
      return st ? findMaintenanceLock(st, query) : null;
    },
    reset() {
      cached = null;
      inflight = null;
    },
  };
}

/**
 * 이 상호작용의 커맨드가 점검 중이면 ephemeral 안내 임베드로 답하고 true 를 돌려줍니다.
 * 아니면 false — 호출한 쪽이 평소처럼 처리하면 됩니다.
 */
export async function replyIfUnderMaintenance({ interaction, maintenance, log = () => {} }) {
  if (!maintenance) return false;
  let lock = null;
  try {
    lock = await maintenance.lockFor(commandQueryOf(interaction));
  } catch (error) {
    log(`[maintenance] 확인 실패 — ${error && error.message ? error.message : error}`);
    return false;
  }
  if (!lock) return false;
  try {
    await interaction.reply({ embeds: [maintenanceNoticeEmbed(lock)], ephemeral: true });
  } catch (error) {
    log(`[maintenance] 안내를 보내지 못했어요 — ${error && error.message ? error.message : error}`);
  }
  return true;
}
