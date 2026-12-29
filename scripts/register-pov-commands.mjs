#!/usr/bin/env node
// /다른시점 명령을 한 서버(테스트 서버)에만 등록·해제합니다. 전역 등록은 하지 않습니다.
//
//	등록: CLIP_BOT_TOKEN=... GUILD_ID=<테스트 서버 ID> node scripts/register-pov-commands.mjs
//	해제: CLIP_BOT_TOKEN=... GUILD_ID=<테스트 서버 ID> node scripts/register-pov-commands.mjs --remove
//	확인: CLIP_BOT_TOKEN=... GUILD_ID=<테스트 서버 ID> node scripts/register-pov-commands.mjs --list
//
// 이 스크립트가 PUT 하는 목록은 봇이 ENABLE_POV=1 · POV_GUILD_ID=<테스트 서버> 일 때 그 서버에
// 등록하는 목록과 같습니다(기본 명령 + /다른시점). 다른 서버의 명령 목록은 건드리지 않습니다.

import { POV_COMMAND_NAME, guildCommandDefinitions } from "../src/pov/command.js";

const token = process.env.CLIP_BOT_TOKEN || process.env.DISCORD_TOKEN || "";
const guildId = process.env.POV_GUILD_ID || process.env.GUILD_ID || "";
const mode = process.argv.includes("--remove") ? "remove" : process.argv.includes("--list") ? "list" : "register";
const API = "https://discord.com/api/v10";

if (!token || !guildId) {
  console.error("CLIP_BOT_TOKEN(또는 DISCORD_TOKEN) 과 GUILD_ID(테스트 서버) 가 필요합니다.");
  process.exit(1);
}

async function discord(path, init = {}) {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: { authorization: `Bot ${token}`, ...(init.headers || {}) },
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`HTTP ${response.status} ${text.slice(0, 300)}`);
  }
  return response.status === 204 ? null : response.json();
}

const me = await discord("/users/@me");
const applicationId = process.env.DISCORD_APPLICATION_ID || me.id;
const basePath = `/applications/${applicationId}/guilds/${guildId}/commands`;

if (mode === "list") {
  const list = await discord(basePath);
  console.log(`서버 ${guildId} 명령 ${list.length}개:`);
  for (const command of list) console.log(`  /${command.name} — ${command.description || ""}`);
  process.exit(0);
}

if (mode === "remove") {
  const list = await discord(basePath);
  const target = list.find((command) => command && command.name === POV_COMMAND_NAME);
  if (!target) {
    console.log(`이 서버에 /${POV_COMMAND_NAME} 명령이 없어요.`);
    process.exit(0);
  }
  await discord(`${basePath}/${target.id}`, { method: "DELETE" });
  console.log(`/${POV_COMMAND_NAME} 명령을 서버 ${guildId} 에서 뺐어요. 다른 명령은 그대로예요.`);
  process.exit(0);
}

const body = guildCommandDefinitions(guildId, { ENABLE_POV: "1", POV_GUILD_ID: guildId });
const list = await discord(basePath, {
  method: "PUT",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
console.log(`등록 완료 ${list.length}개 (서버 ${guildId}, 전역 등록 아님):`);
for (const command of list) console.log(`  /${command.name} — ${command.description || ""}`);
