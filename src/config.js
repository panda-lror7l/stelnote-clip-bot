// 환경변수 읽기. 비밀값은 여기서만 다루고 로그·화면에는 찍지 않는다.

import fs from "node:fs";
import path from "node:path";
import { MEMBERS, pickMembers } from "./members.js";
import { clampInt } from "./util.js";
import { DEFAULT_MAINTENANCE_URL, MAINTENANCE_TIMEOUT_MS, MAINTENANCE_TTL_MS } from "./maintenance.js";

export const VERSION = "0.1.0";

/** 방송을 켜고 이만큼은 "워밍업" — 오프닝 인사·대기방 채팅이 터지는 구간이라 알림·클립 모두 건너뛴다. */
export const DEFAULT_WARMUP_MS = 10 * 60 * 1000;
export const MAX_WARMUP_MS = 6 * 60 * 60 * 1000;

/** KEY=VALUE 한 줄짜리 .env 를 읽어 process.env 에 채운다(이미 있는 값은 두고). */
export function loadEnvFile(file, env = process.env) {
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    return env;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match) continue;
    const key = match[1];
    let value = match[2];
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (env[key] == null || env[key] === "") env[key] = value;
  }
  return env;
}

/** 작업 폴더와 컨테이너 폴더의 .env 를 차례로 읽는다. */
export function loadEnvFiles(env = process.env) {
  loadEnvFile(path.resolve(process.cwd(), ".env"), env);
  loadEnvFile("/home/container/.env", env);
  return env;
}

function dataDirOf(env) {
  const given = String(env.DATA_DIR || "").trim();
  if (given) return path.resolve(given);
  // SillyDev/Pterodactyl 컨테이너는 /home/container 가 작업 폴더다.
  if (fs.existsSync("/home/container")) return "/home/container/data";
  return path.resolve(process.cwd(), "data");
}

/** 0보다 큰 소수 환경변수. 비었거나 엉뚱한 값이면 기본값. */
function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** 0~1 비율 환경변수(? 비율 등). */
function shareOf(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 && n <= 1 ? n : fallback;
}

export function createConfig(env = process.env) {
  loadEnvFiles(env);
  const ids = String(env.WATCH_MEMBERS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const members = ids.length ? pickMembers(ids).map((id) => MEMBERS.find((m) => m.id === id)) : MEMBERS.slice();

  return {
    version: VERSION,
    port: clampInt(env.PORT || env.SERVER_PORT, 1, 65535, 7042),
    host: String(env.HOST || "0.0.0.0"),
    dataDir: dataDirOf(env),
    // /대시보드 가 보여 줄 메모리 한도 — 호스팅 서버가 바뀌면 환경변수로 맞춘다.
    memoryLimitMb: clampInt(env.MEMORY_LIMIT_MB, 32, 8192, 256),
    // 한 프로세스에 봇이 둘 이상일 때(개인 봇 컨테이너)는 CLIP_BOT_TOKEN 으로 구분한다.
    discordToken: String(env.CLIP_BOT_TOKEN || env.DISCORD_TOKEN || "").trim(),
    // POST /broadcast 인증 — 개인 봇(tabi-my-bot)과 같은 값을 쓴다. 비어 있으면 공지 수신을 끈다.
    broadcastSecret: String(env.BROADCAST_SECRET || "").trim(),
    // 점검 모드 — 개인 봇(tabi-my-bot) `/점검모드` 잠금을 이 봇 커맨드에도 적용한다.
    maintenance: {
      url: String(env.MAINTENANCE_URL || "").trim() || DEFAULT_MAINTENANCE_URL,
      ttlMs: clampInt(env.MAINTENANCE_TTL_MS, 1000, 600000, MAINTENANCE_TTL_MS),
      timeoutMs: clampInt(env.MAINTENANCE_TIMEOUT_MS, 100, 10000, MAINTENANCE_TIMEOUT_MS),
    },
    // /제보 — 표와 채널 자리는 여기에만 둔다(로그·화면에 찍지 않는다).
    report: {
      channelId: String(env.REPORT_CHANNEL_ID || "").trim(),
      notionToken: String(env.NOTION_TOKEN || "").trim(),
      notionTableId: String(env.NOTION_FEEDBACK_TABLE_ID || "").trim(),
    },
    members,
    pollMs: clampInt(env.POLL_MS, 20000, 600000, 60000),
    windowSec: clampInt(env.WINDOW_SEC, 5, 60, 10),
    connectRetryMs: clampInt(env.CONNECT_RETRY_MS, 10000, 600000, 60000),
    backfillEveryMs: clampInt(env.BACKFILL_EVERY_MS, 60000, 3600000, 300000),
    digestHour: clampInt(env.DIGEST_HOUR, 0, 23, 9),
    topPeaks: clampInt(env.TOP_PEAKS, 1, 5, 5),
    // 방송 시작 후 워밍업(기본 10분). 실시간 알림과 클립 후보가 함께 이 값을 따른다.
    warmupMs: clampInt(env.WARMUP_MS, 0, MAX_WARMUP_MS, DEFAULT_WARMUP_MS),
    fire: {
      ratio: positiveNumber(env.FIRE_RATIO, 2.4),
      minCount: clampInt(env.FIRE_MIN_COUNT, 3, 200, 7),
      cooldownMs: clampInt(env.FIRE_COOLDOWN_MS, 30000, 1800000, 180000),
      // 방송 시작 후 이 시간 안에 찍힌 구간은 클립 후보에서 뺀다.
      warmupMs: clampInt(env.CLIP_WARMUP_MS || env.WARMUP_MS, 0, MAX_WARMUP_MS, DEFAULT_WARMUP_MS),
    },
    realtime: {
      ratio: positiveNumber(env.REALTIME_RATIO, 2.2),
      minPerMin: clampInt(env.REALTIME_MIN_PER_MIN, 5, 2000, 30),
      // 봇을 재시작·재접속한 직후 평소 기준선이 빈 상태에서 가짜 급등이 뜨지 않게 — 기본 6칸(60초)
      minWindows: clampInt(env.REALTIME_MIN_WINDOWS, 1, 60, 6),
      // ? 반응이 몰렸을 때 — 비율·분당 건수·배수를 따로 둔다.
      questionShare: shareOf(env.REALTIME_QUESTION_SHARE, 0.25),
      questionMinPerMin: clampInt(env.REALTIME_QUESTION_MIN_PER_MIN, 5, 2000, 24),
      questionRatio: positiveNumber(env.REALTIME_QUESTION_RATIO, 1.8),
      // ?·ㅋㅋ 구분 없이 채팅창 자체가 아주 활발할 때.
      activeMinPerMin: clampInt(env.REALTIME_ACTIVE_MIN_PER_MIN, 5, 2000, 80),
      activeRatio: positiveNumber(env.REALTIME_ACTIVE_RATIO, 1.5),
      cooldownMs: clampInt(env.REALTIME_COOLDOWN_MS, 60000, 3600000, 300000),
      // 방송 시작 후 이 시간이 지나기 전에는 실시간 급등 알림을 보내지 않는다.
      warmupMs: clampInt(env.REALTIME_WARMUP_MS || env.WARMUP_MS, 0, MAX_WARMUP_MS, DEFAULT_WARMUP_MS),
    },
    // 🎤 콘서트 무대·멤버 등장 감지 — 공식 채널 채팅에서 짧은 창 동안 이름 언급이 몰릴 때.
    //   alertChannelId 는 개인/테스트 채널에만 조용히 보낼 때 쓴다(비어 있으면 타임라인 태그만).
    stage: {
      windowMs: clampInt(env.STAGE_WINDOW_MS, 5000, 120000, 30000),
      minMentions: clampInt(env.STAGE_MIN_MENTIONS, 2, 200, 8),
      cooldownMs: clampInt(env.STAGE_COOLDOWN_MS, 60000, 1800000, 240000),
      alertChannelId: String(env.STAGE_ALERT_CHANNEL_ID || "").replace(/\D/g, ""),
    },
  };
}
