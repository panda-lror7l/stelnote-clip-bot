// 💬 제보 답변 — #봇-제보 에 올린 제보 카드에서 바로 답장을 보냅니다.
//   이 봇이 보낸 카드의 [💬 답변하기] 버튼은 이 봇에게만 돌아오므로(디스코드 규칙),
//   버튼·입력창·DM 발송을 여기서 직접 처리합니다.
//   스텔노트 알림 봇이 보낸 카드는 그 봇의 우클릭 메뉴(💬 제보 답변하기)가 맡습니다.
//   운영자(OWNER_ID) + 타비 & 스텔 서버(OWNER_GUILD_ID) 안에서만 동작합니다.

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";

export const OWNER_ID = "940763046463291472";
export const OWNER_GUILD_ID = "1546731361757569125";
export const REPORT_CHANNEL_ID = "1582008934456369304";
export const REPLY_BUTTON_PREFIX = "reply_report"; // reply_report:{botType}:{userId}
export const REPLY_MODAL_PREFIX = "reply_report_modal"; // reply_report_modal:{botType}:{userId}:{messageId}
export const REPLY_BOT_TYPE = "clip";
export const REPLY_BOT_LABEL = "자동클립 수집 봇";
export const REPLY_MIN = 2;
export const REPLY_MAX = 1800;
export const QUOTE_MAX = 900;
/** 디스코드가 "이 사람에게 DM 을 보낼 수 없음" 이라고 답하는 코드. */
export const DM_BLOCKED_CODE = 50007;

/** "hhht_41_42918 (1382974908543270933)" → 이름과 유저 ID. */
export function parsePersonField(value) {
  const text = String(value == null ? "" : value).trim();
  const match = text.match(/\((\d{5,25})\)\s*$/);
  if (!match) return { userId: "", userName: text };
  return { userId: match[1], userName: text.slice(0, match.index).trim() };
}

/** 코드 블록(```)으로 감싼 제보 본문을 꺼냅니다. */
export function quoteOf(description) {
  const text = String(description == null ? "" : description)
    .replace(/^\s*```[a-z]*\s*\n?/i, "")
    .replace(/\n?```\s*$/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (text.length <= QUOTE_MAX) return text;
  return `${text.slice(0, QUOTE_MAX - 1).trim()}…`;
}

/**
 * 제보 카드에서 보낸 사람과 원문을 읽습니다. 이 봇이 보낸 카드가 아니면 null.
 * @param {{embeds?: Array<object>}} message
 * @returns {{userId: string, userName: string, quote: string} | null}
 */
export function readReport(message) {
  const embeds = (message && Array.isArray(message.embeds) && message.embeds) || [];
  for (const embed of embeds) {
    const fields = (embed && Array.isArray(embed.fields) && embed.fields) || [];
    const person = fields.find((field) => String((field && field.name) || "").includes("보낸 사람"));
    if (!person) continue;
    const { userId, userName } = parsePersonField(person.value);
    if (!userId) continue;
    return { userId, userName, quote: quoteOf(embed.description) };
  }
  return null;
}

/** 카드 아래 [💬 답변하기] 버튼 한 줄. */
export function replyButtonRow(userId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${REPLY_BUTTON_PREFIX}:${REPLY_BOT_TYPE}:${userId}`)
      .setLabel("💬 답변하기")
      .setStyle(ButtonStyle.Primary)
  );
}

/** 답변 입력창. 누가 어느 제보에 답하는지 custom_id 에 담아 둡니다. */
export function replyModalFor({ userId, messageId = "", quote = "" }) {
  const input = new TextInputBuilder()
    .setCustomId("답변")
    .setLabel("보낼 답변 (제보한 사람에게 DM 으로 가요)")
    .setStyle(TextInputStyle.Paragraph)
    .setMinLength(REPLY_MIN)
    .setMaxLength(REPLY_MAX)
    .setRequired(true);
  if (quote) input.setPlaceholder(quote.slice(0, 100));
  return new ModalBuilder()
    .setCustomId(`${REPLY_MODAL_PREFIX}:${REPLY_BOT_TYPE}:${userId}:${messageId || 0}`)
    .setTitle("제보 답변 보내기")
    .addComponents(new ActionRowBuilder().addComponents(input));
}

/** 버튼·모달의 custom_id 를 풉니다. */
export function parseReplyId(customId, prefix = REPLY_BUTTON_PREFIX) {
  const parts = String(customId == null ? "" : customId).split(":");
  if (parts.length < 3 || parts[0] !== prefix || parts[1] !== REPLY_BOT_TYPE) return null;
  const userId = String(parts[2] || "").replace(/\D/g, "");
  const messageId = String(parts[3] || "").replace(/\D/g, "");
  if (!userId) return null;
  return { userId, messageId };
}

/** 운영자 + 타비 & 스텔 서버인지 확인합니다. */
export function authorize(interaction) {
  const userId = interaction && interaction.user ? String(interaction.user.id || "") : "";
  if (userId !== OWNER_ID) return { ok: false, reason: "이 버튼은 운영자만 쓸 수 있어요." };
  const guildId = interaction && interaction.guildId ? String(interaction.guildId) : "";
  if (guildId && guildId !== OWNER_GUILD_ID) return { ok: false, reason: "이 서버에서는 쓸 수 없어요." };
  const channelId = interaction && interaction.channelId ? String(interaction.channelId) : "";
  if (channelId && channelId !== REPORT_CHANNEL_ID) {
    return { ok: false, reason: `제보 카드가 있는 <#${REPORT_CHANNEL_ID}> 에서만 쓸 수 있어요.` };
  }
  return { ok: true };
}

/** 제보한 사람에게 보낼 답변 카드. */
export function answerEmbed({ quote = "", answer, now = Date.now() }) {
  const embed = {
    title: "💬 운영자 답변",
    color: 0x5865f2,
    description: [
      String(answer || "").trim(),
      "",
      "—",
      "`#봇-제보`에 보내 주신 제보에 대한 답장이에요. 더 궁금한 점은 `/제보`로 다시 보내 주세요.",
    ].join("\n"),
    footer: { text: `${REPLY_BOT_LABEL} · 비공식 팬 도구` },
    timestamp: new Date(now).toISOString(),
  };
  const quoted = String(quote || "").trim();
  if (quoted) {
    embed.fields = [
      { name: "📝 보낸 제보", value: `> ${quoted.replace(/\n/g, "\n> ")}`.slice(0, 1024), inline: false },
    ];
  }
  return embed;
}

/** #봇-제보 에 남길 "답변 전달 완료" 카드. */
export function noteEmbed({ userId, userName = "", answer, now = Date.now() }) {
  return {
    title: "✅ 답변 전달 완료",
    color: 0x57f287,
    description: String(answer || "").trim(),
    fields: [
      { name: "받은 사람", value: `${userName ? `${userName} ` : ""}(${userId})`, inline: true },
      { name: "보낸 봇", value: REPLY_BOT_LABEL, inline: true },
      { name: "전달 시각", value: `<t:${Math.floor(Number(now) / 1000)}:f>`, inline: false },
    ],
    footer: { text: "스텔노트 · 비공식 팬 도구" },
  };
}

/** 답변 글자 다듬기 — 줄바꿈은 살리고 제어 문자만 걷어냅니다. */
export function cleanAnswer(value) {
  return String(value == null ? "" : value)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}

/** 실패 이유를 사람이 읽을 문장으로. */
export function failureText(error) {
  const code = error && error.code != null ? String(error.code) : "";
  const status = error && (error.status || error.httpStatus) ? Number(error.status || error.httpStatus) : 0;
  if (code === String(DM_BLOCKED_CODE) || /cannot send messages to this user/i.test(String(error && error.message))) {
    return "상대방이 DM 을 막아 두어 전달하지 못했어요. 답변은 여기에만 남겨 둘게요.";
  }
  if (status === 403) return `${REPLY_BOT_LABEL} 이 그 사람에게 말을 걸 수 없어요(403). 서버에 함께 있는지 확인해 주세요.`;
  if (status === 404) return "그 유저를 찾지 못했어요. 유저 ID 를 다시 확인해 주세요.";
  return `답변을 보내지 못했어요.${status ? ` (HTTP ${status})` : ""}`;
}

/** [💬 답변하기] 버튼 → 답변 입력창. */
export async function handleReplyButton({ interaction, log = () => {} }) {
  const guard = authorize(interaction);
  if (!guard.ok) return interaction.reply({ content: guard.reason, ephemeral: true });

  const target = parseReplyId(interaction.customId);
  if (!target) return interaction.reply({ content: "답변할 제보를 찾지 못했어요.", ephemeral: true });

  const report = readReport(interaction.message);
  const quote = report && report.userId === target.userId ? report.quote : "";
  try {
    await interaction.showModal(replyModalFor({ userId: target.userId, messageId: interaction.message.id, quote }));
  } catch (error) {
    log(`[clip] 제보 답변 입력창을 열지 못했어요 — ${error && error.message ? error.message : error}`);
  }
}

/** 답변 입력창 제출 — 제보한 사람에게 DM, 채널에는 기록. */
export async function handleReplyModal({ interaction, log = () => {} }) {
  const guard = authorize(interaction);
  if (!guard.ok) return interaction.reply({ content: guard.reason, ephemeral: true });

  const target = parseReplyId(interaction.customId, REPLY_MODAL_PREFIX);
  if (!target) {
    return interaction.reply({ content: "답변할 제보를 찾지 못했어요. 카드에서 다시 눌러 주세요.", ephemeral: true });
  }

  const answer = cleanAnswer(interaction.fields.getTextInputValue("답변"));
  if (answer.length < REPLY_MIN) return interaction.reply({ content: "답변 내용을 조금 더 적어 주세요.", ephemeral: true });
  if (answer.length > REPLY_MAX) {
    return interaction.reply({ content: `답변은 ${REPLY_MAX}자까지 보낼 수 있어요.`, ephemeral: true });
  }

  await interaction.deferReply({ ephemeral: true });

  // 답장에는 원문을 인용하려고 제보 카드를 한 번 더 읽습니다.
  let report = null;
  if (target.messageId) {
    try {
      report = readReport(await interaction.channel.messages.fetch(target.messageId));
    } catch {
      report = null;
    }
  }
  const userName = report && report.userId === target.userId ? report.userName : "";
  const quote = (report && report.quote) || "";
  const now = Date.now();

  try {
    await interaction.user.send({ embeds: [answerEmbed({ quote, answer, now })] });
  } catch (error) {
    log(`[clip] 제보 답변 DM 실패 — ${error && error.code ? error.code : ""} ${error && error.message ? error.message : error}`);
    return interaction.editReply({ content: `⚠️ ${failureText(error)}` });
  }

  let noted = true;
  try {
    const payload = { embeds: [noteEmbed({ userId: target.userId, userName, answer, now })] };
    if (target.messageId) payload.reply = { messageReference: target.messageId, failIfNotExists: false };
    await interaction.channel.send(payload);
  } catch (error) {
    noted = false;
    log(`[clip] 제보 답변 기록 실패 — ${error && error.message ? error.message : error}`);
  }

  return interaction.editReply({
    content: noted
      ? `✅ ${userName || "제보한 분"}에게 답변을 DM 으로 보냈어요.`
      : "✅ 답변은 DM 으로 보냈지만 이 채널에 기록을 남기지 못했어요.",
  });
}
