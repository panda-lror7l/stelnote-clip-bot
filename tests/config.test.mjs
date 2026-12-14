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
  assert.equal(config.realtime.ratio, 2.8);
  assert.equal(config.realtime.minPerMin, 30);
  assert.equal(config.realtime.cooldownMs, 300000);
});

test("실시간 알림 기준은 환경변수로 바꾼다", () => {
  const config = createConfig({ REALTIME_RATIO: "3.5", REALTIME_MIN_PER_MIN: "80", REALTIME_COOLDOWN_MS: "600000" });
  assert.equal(config.realtime.ratio, 3.5);
  assert.equal(config.realtime.minPerMin, 80);
  assert.equal(config.realtime.cooldownMs, 600000);
});
