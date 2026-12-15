// /제보 — 시청자가 보낸 버그·건의·문의를 비공개 노션 제보 표와 운영자 채널에 함께 남깁니다.
//   표·채널 주소와 토큰은 환경변수(config.report)에서만 읽고 로그에 찍지 않습니다.
//   둘 중 한 곳만 성공해도 접수로 보고, 둘 다 실패했을 때만 다시 보내 달라고 안내합니다.

import { kstDate } from "./util.js";
import { REPORT_MODAL_ID } from "./dashboard.js";
import { replyButtonRow } from "./reply.js";

const NOTION_VERSION = "2022-06-28";
const NOTION_API = "https://api.notion.com/v1";

export const REPORT_SOURCE = "자동클립 수집 봇";
export const REPORT_COOLDOWN_MS = 60 * 1000;
export const REPORT_BODY_MIN = 5;
export const REPORT_BODY_MAX = 1000;

const SUMMARY_MAX = 260;
const ROW_STATUS = "📥 접수";

export const REPORT_KINDS = [
  { value: "bug", label: "🐞 오류 제보", color: 0xff6f7f },
  { value: "idea", label: "💡 기능 건의", color: 0xffc14b },
  { value: "other", label: "✉️ 기타 문의", color: 0x8ec7ff },
];

export const REPORT_CHOICES = [
  { name: "버그", value: "bug" },
  { name: "건의·아이디어", value: "idea" },
  { name: "기타", value: "other" },
];

/** 유형 값 -> 종류. 비었거나 모르는 값이면 기타. */
export function findReportKind(value) {
  const key = String(value == null ? "" : value).trim().toLowerCase();
  return REPORT_KINDS.find((kind) => kind.value === key) || REPORT_KINDS[2];
}

/** 제보 본문 정리 — 제어 문자만 걷어내고 줄바꿈은 살립니다. */
export function cleanReportBody(value) {
  return String(value == null ? "" : value)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u2028\u2029]/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}

/** 노션 표의 접수일 칸 모양(YYYY.MM.DD). */
export function kstDotDate(ms) {
  return String(kstDate(ms) || "").replace(/-/g, ".");
}

/** 한 칸에 넣을 글자 — 줄바꿈·겹친 공백은 한 칸으로 눌러 담습니다. */
export function cellText(value, max = SUMMARY_MAX) {
  const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > max ? `${text.slice(0, max - 1).trim()}…` : text;
}

function userText(user) {
  if (!user) return "";
  const name = String(user.tag || user.username || "").trim();
  return name ? `${name} (${user.id})` : String(user.id || "");
}

function guildText(guild) {
  if (!guild || !guild.id) return "DM";
  return guild.name ? `${guild.name} (${guild.id})` : `서버 ${guild.id}`;
}

/** 노션 표 한 줄 — 접수일 | 유형 | 내용 요약 | 상태 | 답변·처리 메모 */
export function reportTableRow({ kind, body, user, guild, now = Date.now() }) {
  const cell = (text) => (text ? [{ type: "text", text: { content: text } }] : []);
  return [
    cell(kstDotDate(now)),
    cell(kind.label),
    cell(cellText(`[${REPORT_SOURCE}] ${body}`)),
    cell(ROW_STATUS),
    cell(cellText(`디스코드 /제보 · ${guildText(guild)} · ${userText(user)}`)),
  ];
}

/** 운영자 채널에 보낼 카드. */
export function reportEmbed({ kind, body, user, guild, now = Date.now() }) {
  return {
    title: `${kind.label} · ${REPORT_SOURCE}`.slice(0, 250),
    color: kind.color,
    description: "```\n" + String(body).replace(/```/g, "'''") + "\n```",
    fields: [
      { name: "보낸 사람", value: cellText(userText(user), 200) || "—", inline: true },
      { name: "서버", value: cellText(guildText(guild), 200), inline: true },
      { name: "시각", value: `<t:${Math.floor(Number(now) / 1000)}:f>`, inline: false },
    ],
    footer: { text: "/제보 · 스텔노트 비공식 봇" },
  };
}

const lastSentAt = new Map();

/** 같은 사람이 1분 안에 또 보냈는지. */
export function coolingDown(userId, now = Date.now()) {
  if (!userId) return false;
  const at = lastSentAt.get(String(userId));
  return Boolean(at) && Number(now) - at < REPORT_COOLDOWN_MS;
}

export function markCoolingDown(userId, now = Date.now()) {
  if (!userId) return;
  lastSentAt.set(String(userId), Number(now));
  if (lastSentAt.size > 500) {
    for (const [key, at] of lastSentAt) {
      if (Number(now) - at >= REPORT_COOLDOWN_MS) lastSentAt.delete(key);
    }
  }
}

/** 테스트에서 쿨타임 기록을 비웁니다. */
export function resetCooldowns() {
  lastSentAt.clear();
}

function notionHeaders(token) {
  return {
    authorization: `Bearer ${token}`,
    "notion-version": NOTION_VERSION,
    "content-type": "application/json",
  };
}

function plainText(cell) {
  if (!Array.isArray(cell)) return "";
  return cell
    .map((part) => (part && (part.plain_text || (part.text && part.text.content))) || "")
    .join("")
    .trim();
}

/** 표에서 내용이 들어 있는 마지막 줄 — 그 뒤에 새 줄을 끼워 넣으려고 찾습니다. */
export async function lastFilledRowId({ token, tableId, fetchImpl = fetch }) {
  const url = `${NOTION_API}/blocks/${encodeURIComponent(tableId)}/children?page_size=100`;
  const response = await fetchImpl(url, { headers: notionHeaders(token) });
  if (!response || !response.ok) return "";
  const data = await response.json().catch(() => null);
  const results = Array.isArray(data && data.results) ? data.results : [];
  let anchor = "";
  for (const block of results) {
    if (!block || block.type !== "table_row") continue;
    const cells = (block.table_row && block.table_row.cells) || [];
    if (cells.some((cell) => plainText(cell))) anchor = String(block.id || "");
  }
  return anchor;
}

/** 노션 제보 표에 한 줄 추가합니다. 설정이 없으면 건너뜁니다. */
export async function addReportRow({ report, row, fetchImpl = fetch }) {
  const token = String((report && report.notionToken) || "").trim();
  const tableId = String((report && report.notionTableId) || "").trim();
  if (!token || !tableId) return { ok: false, skipped: true };

  const body = { children: [{ object: "block", type: "table_row", table_row: { cells: row } }] };
  try {
    const anchor = await lastFilledRowId({ token, tableId, fetchImpl });
    if (anchor) body.after = anchor;
  } catch {
    // 줄 위치를 못 찾으면 표 맨 끝에 붙입니다.
  }

  const url = `${NOTION_API}/blocks/${encodeURIComponent(tableId)}/children`;
  try {
    const response = await fetchImpl(url, {
      method: "PATCH",
      headers: notionHeaders(token),
      body: JSON.stringify(body),
    });
    return { ok: Boolean(response && response.ok), status: response ? response.status : 0 };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** 운영자 채널에 카드를 보냅니다. 채널 ID 가 없으면 건너뜁니다.
 *  카드 아래에는 [💬 답변하기] 버튼을 붙입니다 — 누르면 이 봇이 답변 입력창을 열어 줍니다. */
export async function sendReportToChannel({ client, channelId, embed, components = [] }) {
  const id = String(channelId || "").trim();
  if (!id || !client || !client.channels) return { ok: false, skipped: true };
  try {
    const channel = await client.channels.fetch(id);
    if (!channel || typeof channel.send !== "function") return { ok: false, status: 0 };
    const payload = { allowedMentions: { parse: [] }, embeds: [embed] };
    if (Array.isArray(components) && components.length) payload.components = components.slice(0, 5);
    await channel.send(payload);
    return { ok: true };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** 접수 안내 문구. */
export function reportResultText({ kind, notion, discord }) {
  if (!notion.ok && !discord.ok) {
    return "제보를 보내지 못했어요. 잠시 뒤에 다시 한 번 보내 주세요.";
  }
  const lines = [`✅ 제보 접수 완료 — ${kind.label}`, "보내 주신 내용은 운영자 제보함에 정리해 둘게요. 고마워요!"];
  if (!notion.ok || !discord.ok) lines.push("(알림 일부가 늦게 도착할 수 있어요)");
  return lines.join("\n");
}

/** 접수할 곳이 하나라도 연결돼 있는지. */
export function reportReady(report) {
  const hasNotion = Boolean(
    String((report && report.notionToken) || "").trim() && String((report && report.notionTableId) || "").trim()
  );
  const hasChannel = Boolean(String((report && report.channelId) || "").trim());
  return hasNotion || hasChannel;
}

/** 노션 표·운영자 채널로 실제로 보냅니다. */
async function deliverReport({ interaction, report, kind, body, fetchImpl = fetch, now = Date.now() }) {
  const user = interaction.user || (interaction.member && interaction.member.user) || null;
  const guild = {
    id: interaction.guildId ? String(interaction.guildId) : "",
    name: (interaction.guild && interaction.guild.name) || "",
  };
  const notion = await addReportRow({
    report,
    row: reportTableRow({ kind, body, user, guild, now }),
    fetchImpl,
  });
  const discord = await sendReportToChannel({
    client: interaction.client,
    channelId: report.channelId,
    embed: reportEmbed({ kind, body, user, guild, now }),
    components: user && user.id ? [replyButtonRow(String(user.id))] : [],
  });
  return { notion, discord };
}

/** 대시보드에서 여는 제보 입력창(디스코드 모달). */
export function dashboardReportModal() {
  return {
    custom_id: REPORT_MODAL_ID,
    title: "개발자에게 제보하기",
    components: [
      {
        type: 1,
        components: [
          {
            type: 4,
            custom_id: "내용",
            label: "어떤 점이 이상한가요?",
            style: 2,
            min_length: REPORT_BODY_MIN,
            max_length: REPORT_BODY_MAX,
            required: true,
            placeholder: "예) /대시보드에 지연 표시가 계속 떠요",
          },
        ],
      },
    ],
  };
}

/** 대시보드의 제보 모달 — /제보 와 같은 곳(노션 표·운영자 채널)으로 보냅니다. */
export async function handleDashboardReport({
  interaction,
  config,
  log = () => {},
  fetchImpl = fetch,
  now = Date.now(),
}) {
  const report = (config && config.report) || {};
  const body = cleanReportBody(interaction.fields.getTextInputValue("내용"));
  const kind = findReportKind("bug");

  if (body.length < REPORT_BODY_MIN || body.length > REPORT_BODY_MAX) {
    return interaction.reply({
      content: `제보 내용은 ${REPORT_BODY_MIN}자 이상 ${REPORT_BODY_MAX}자까지 보낼 수 있어요.`,
      ephemeral: true,
    });
  }
  if (!reportReady(report)) {
    return interaction.reply({ content: "제보 접수가 아직 연결되지 않았어요.", ephemeral: true });
  }

  const user = interaction.user || (interaction.member && interaction.member.user) || null;
  const userId = user ? String(user.id || "") : "";
  if (coolingDown(userId, now)) {
    return interaction.reply({
      content: `제보는 ${REPORT_COOLDOWN_MS / 1000}초에 한 번 보낼 수 있어요. 잠시 뒤 다시 보내 주세요.`,
      ephemeral: true,
    });
  }

  await interaction.deferReply({ ephemeral: true });
  const { notion, discord } = await deliverReport({ interaction, report, kind, body, fetchImpl, now });
  if (notion.ok || discord.ok) markCoolingDown(userId, now);
  else log(`[clip] 제보 전달 실패 — 노션 ${notion.status || "-"} · 채널 ${discord.status || "-"}`);
  return interaction.editReply({ content: reportResultText({ kind, notion, discord }) });
}

/** /제보 처리 — 본인에게만 보이는 답으로 접수 여부를 알립니다. */
export async function handleReport({ interaction, config, log = () => {}, fetchImpl = fetch, now = Date.now() }) {
  const report = (config && config.report) || {};
  const body = cleanReportBody(interaction.options.getString("내용"));
  const kind = findReportKind(interaction.options.getString("유형"));

  if (body.length < REPORT_BODY_MIN || body.length > REPORT_BODY_MAX) {
    return interaction.reply({
      content: `제보 내용은 ${REPORT_BODY_MIN}자 이상 ${REPORT_BODY_MAX}자까지 보낼 수 있어요.`,
      ephemeral: true,
    });
  }

  const hasNotion = Boolean(String(report.notionToken || "").trim() && String(report.notionTableId || "").trim());
  const hasChannel = Boolean(String(report.channelId || "").trim());
  if (!reportReady(report)) {
    return interaction.reply({ content: "제보 접수가 아직 연결되지 않았어요.", ephemeral: true });
  }

  const user = interaction.user || (interaction.member && interaction.member.user) || null;
  const userId = user ? String(user.id || "") : "";
  if (coolingDown(userId, now)) {
    return interaction.reply({
      content: `제보는 ${REPORT_COOLDOWN_MS / 1000}초에 한 번 보낼 수 있어요. 잠시 뒤 다시 보내 주세요.`,
      ephemeral: true,
    });
  }

  await interaction.deferReply({ ephemeral: true });

  const { notion, discord } = await deliverReport({ interaction, report, kind, body, fetchImpl, now });

  if (notion.ok || discord.ok) markCoolingDown(userId, now);
  else log(`[clip] 제보 전달 실패 — 노션 ${notion.status || "-"} · 채널 ${discord.status || "-"}`);

  return interaction.editReply({ content: reportResultText({ kind, notion, discord }) });
}
