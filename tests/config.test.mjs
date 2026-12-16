import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadEnvFile, createConfig } from "../src/config.js";

function tmpEnv(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clip-bot-env-"));
  const file = path.join(dir, ".env");
  fs.writeFileSync(file, text);
  return file;
}

test(".env 읽기 — 키·따옴표·주석", () => {
  const file = tmpEnv(['TZ="Asia/Seoul"', "# 주석", "DISCORD_TOKEN=abc.def", "PORT = 7043", "빈값="].join("\n"));
  const env = {};
  loadEnvFile(file, env);
  assert.equal(env.TZ, "Asia/Seoul");
  assert.equal(env.DISCORD_TOKEN, "abc.def");
  assert.equal(env.PORT, "7043");
  assert.equal(env.빈값, undefined);
});

test(".env 는 이미 있는 값을 덮지 않는다", () => {
  const file = tmpEnv("DISCORD_TOKEN=from-file");
  const env = { DISCORD_TOKEN: "from-panel" };
  loadEnvFile(file, env);
  assert.equal(env.DISCORD_TOKEN, "from-panel");
});

test("없는 파일은 조용히 넘어간다", () => {
  const env = { A: "1" };
  assert.deepEqual(loadEnvFile("/no/such/.env", env), env);
});

test("createConfig — 포트·감시 인원·임계값", () => {
  const config = createConfig({ PORT: "7042", WATCH_MEMBERS: "tabi,lize", FIRE_RATIO: "4", TOP_PEAKS: "9" });
  assert.equal(config.port, 7042);
  assert.deepEqual(
    config.members.map((m) => m.id),
    ["tabi", "lize"]
  );
  assert.equal(config.fire.ratio, 4);
  assert.equal(config.topPeaks, 5, "5개를 넘기지 않는다");
  assert.equal(config.digestHour, 9);
  assert.equal(config.discordToken, "");
  assert.equal(config.realtime.ratio, 2.2);
  assert.equal(config.realtime.minPerMin, 30);
  assert.equal(config.realtime.questionShare, 0.25);
  assert.equal(config.realtime.questionMinPerMin, 24);
  assert.equal(config.realtime.questionRatio, 1.8);
  assert.equal(config.realtime.activeMinPerMin, 80);
  assert.equal(config.realtime.activeRatio, 1.5);
  assert.equal(config.realtime.cooldownMs, 300000);
  assert.equal(config.fire.ratio, 4, "FIRE_RATIO 는 그대로 읽는다");
});

test("폭증·알림 기본 기준은 완화된 값이다", () => {
  const config = createConfig({});
  assert.equal(config.fire.ratio, 2.4);
  assert.equal(config.fire.minCount, 7);
  assert.equal(config.realtime.ratio, 2.2);
});

test("? 몰림·활발 기준도 환경변수로 바꾼다", () => {
  const config = createConfig({
    REALTIME_QUESTION_SHARE: "0.4",
    REALTIME_QUESTION_MIN_PER_MIN: "40",
    REALTIME_QUESTION_RATIO: "2.1",
    REALTIME_ACTIVE_MIN_PER_MIN: "120",
    REALTIME_ACTIVE_RATIO: "1.9",
  });
  assert.equal(config.realtime.questionShare, 0.4);
  assert.equal(config.realtime.questionMinPerMin, 40);
  assert.equal(config.realtime.questionRatio, 2.1);
  assert.equal(config.realtime.activeMinPerMin, 120);
  assert.equal(config.realtime.activeRatio, 1.9);
  // 엉뚱한 ? 비율은 기본값으로 돌아간다.
  assert.equal(createConfig({ REALTIME_QUESTION_SHARE: "3" }).realtime.questionShare, 0.25);
});

test("실시간 알림 기준은 환경변수로 바꾼다", () => {
  const config = createConfig({ REALTIME_RATIO: "3.5", REALTIME_MIN_PER_MIN: "80", REALTIME_COOLDOWN_MS: "600000" });
  assert.equal(config.realtime.ratio, 3.5);
  assert.equal(config.realtime.minPerMin, 80);
  assert.equal(config.realtime.cooldownMs, 600000);
});

test("워밍업 기본값은 10분 — 실시간·클립이 같은 값을 쓴다", () => {
  const config = createConfig({});
  assert.equal(config.warmupMs, 600000);
  assert.equal(config.realtime.warmupMs, 600000);
  assert.equal(config.fire.warmupMs, 600000);
});

test("워밍업은 WARMUP_MS 하나로, 실시간·클립만 따로도 바꾼다", () => {
  assert.equal(createConfig({ WARMUP_MS: "0" }).realtime.warmupMs, 0, "0 이면 워밍업 없음");
  assert.equal(createConfig({ WARMUP_MS: "0" }).fire.warmupMs, 0);

  const together = createConfig({ WARMUP_MS: "900000" });
  assert.equal(together.realtime.warmupMs, 900000);
  assert.equal(together.fire.warmupMs, 900000);

  const split = createConfig({ WARMUP_MS: "900000", REALTIME_WARMUP_MS: "300000", CLIP_WARMUP_MS: "1800000" });
  assert.equal(split.realtime.warmupMs, 300000);
  assert.equal(split.fire.warmupMs, 1800000);
});

test("한 프로세스에 봇이 둘일 때 — CLIP_BOT_TOKEN 이 DISCORD_TOKEN 보다 먼저다", () => {
  assert.equal(createConfig({ CLIP_BOT_TOKEN: "clip-token", DISCORD_TOKEN: "other" }).discordToken, "clip-token");
  assert.equal(createConfig({ DISCORD_TOKEN: "only-discord" }).discordToken, "only-discord", "혼자 쓸 때는 그대로");
  assert.equal(createConfig({ CLIP_BOT_TOKEN: "" }).discordToken, "", "빈 값은 토큰이 아니다");
});
