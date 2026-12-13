// 디스코드 봇 기동 — DISCORD_TOKEN 이 있을 때만 부른다.

import { Client, GatewayIntentBits, Events, ActivityType } from "discord.js";
import { commandDefinitions, handleCommand, memberSuggestions } from "./commands.js";

const PRESENCE = "치지직 하이라이트 감시 중";

/** 서버마다 명령어를 바로 등록한다(전역 등록은 반영까지 한 시간쯤 걸린다). */
export async function registerCommands(client, log = () => {}) {
  const body = commandDefinitions();
  for (const guild of client.guilds.cache.values()) {
    try {
      await guild.commands.set(body);
      log(`[discord] ${guild.name} 명령어 등록`);
    } catch (error) {
      log(`[discord] ${guild.name} 명령어 등록 실패 — ${error && error.message ? error.message : error}`);
    }
  }
}

/**
 * 봇을 켠다. 토큰이 틀리면 던진다 — 부르는 쪽이 수집만 계속 돌린다.
 * @returns {Promise<Client>}
 */
export async function startDiscordBot({ store, collector, config, log = () => {} }) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });

  client.once(Events.ClientReady, async (ready) => {
    log(`[discord] 로그인 — ${ready.user.tag} · 서버 ${ready.guilds.cache.size}곳`);
    try {
      ready.user.setPresence({
        activities: [{ name: PRESENCE, type: ActivityType.Watching }],
        status: "online",
      });
    } catch (e) {
      // 상태 문구는 없어도 그만.
    }
    await registerCommands(ready, log);
  });

  client.on(Events.GuildCreate, async (guild) => {
    try {
      await guild.commands.set(commandDefinitions());
      log(`[discord] ${guild.name} 명령어 등록`);
    } catch (error) {
      log(`[discord] ${guild.name} 명령어 등록 실패 — ${error && error.message ? error.message : error}`);
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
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
    if (!interaction.isChatInputCommand() || interaction.commandName !== "하이라이트") return;
    try {
      await handleCommand({ interaction, store, collector, log });
    } catch (error) {
      log(`[discord] 명령 처리 실패 — ${error && error.message ? error.message : error}`);
      if (interaction.isRepliable() && !interaction.replied) {
        await interaction
          .reply({ content: "처리하다 문제가 생겼어요. 잠시 뒤 다시 불러 주세요.", ephemeral: true })
          .catch(() => {});
      }
    }
  });

  client.on(Events.Error, (error) => {
    log(`[discord] 오류 — ${error && error.message ? error.message : error}`);
  });

  await client.login(config.discordToken);
  return client;
}
