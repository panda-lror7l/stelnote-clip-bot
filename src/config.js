// 환경변수 읽기. 비밀값은 여기서만 다루고 로그·화면에는 찍지 않는다.

import fs from "node:fs";
import path from "node:path";
import { MEMBERS, pickMembers } from "./members.js";
import { clampInt } from "./util.js";

export const VERSION = "0.1.0";

function dataDirOf(env) {
  const given = String(env.DATA_DIR || "").trim();
  if (given) return path.resolve(given);
  // SillyDev/Pterodactyl 컨테이너는 /home/container 가 작업 폴더다.
  if (fs.existsSync("/home/container")) return "/home/container/data";
  return path.resolve(process.cwd(), "data");
}

export function createConfig(env = process.env) {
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
    discordToken: String(env.DISCORD_TOKEN || "").trim(),
    members,
    pollMs: clampInt(env.POLL_MS, 20000, 600000, 60000),
    windowSec: clampInt(env.WINDOW_SEC, 5, 60, 10),
    connectRetryMs: clampInt(env.CONNECT_RETRY_MS, 10000, 600000, 60000),
    backfillEveryMs: clampInt(env.BACKFILL_EVERY_MS, 60000, 3600000, 300000),
    digestHour: clampInt(env.DIGEST_HOUR, 0, 23, 9),
    topPeaks: clampInt(env.TOP_PEAKS, 1, 5, 5),
    fire: {
      ratio: Number(env.FIRE_RATIO) > 0 ? Number(env.FIRE_RATIO) : 3,
      minCount: clampInt(env.FIRE_MIN_COUNT, 3, 200, 8),
      cooldownMs: clampInt(env.FIRE_COOLDOWN_MS, 30000, 1800000, 180000),
    },
  };
}
