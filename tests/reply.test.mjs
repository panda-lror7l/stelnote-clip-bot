import test from "node:test";
import assert from "node:assert/strict";
import {
  OWNER_GUILD_ID,
  OWNER_ID,
  REPLY_BOT_TYPE,
  REPORT_CHANNEL_ID,
  answerEmbed,
  authorize,
  cleanAnswer,
  failureText,
  handleReplyButton,
  handleReplyModal,
  noteEmbed,
  parsePersonField,
  parseReplyId,
  quoteOf,
  readReport,
  replyButtonRow,
  replyModalFor,
} from "../src/reply.js";
import { sendReportToChannel } from "../src/report.js";

const NOW = Date.parse("2026-12-16T04:00:00.000Z");
const REPORTER = "1382974908543270933";

// 실제 #봇-제보 카드 모양 그대로.
const REPORT_MESSAGE = {
  id: "1582433978189615125",
  embeds: [
    {
      title: "✉️ 기타 문의 · 자동클립 수집 봇",
      description: "```\n방송 시작 알림이 너무 늦어요\n```",
      fields: [
        { name: "보낸 사람", value: `hhht_41_42918 (${REPORTER})`, inline: true },
        { name: "서버", value: "Stellive✨ (1564171183677767711)", inline: true },
      ],
    },
  ],
};

function interactionOf(extra = {}) {
  return {
    user: { id: OWNER_ID, username: "yong_arc." },
    guildId: OWNER_GUILD_ID,
    channelId: REPORT_CHANNEL_ID,
    ...extra,
  };
}

function fakeMessageChannel() {
  const sent = [];
  const fetch = async (id) => {
    if (String(id) === REPORT_MESSAGE.id) return REPORT_MESSAGE;
    throw new Error("unknown message");
  };
  return {
    sent,
    messages: { fetch },
    async send(payload) {
      sent.push(payload);
      return { id: `note-${sent.length}` };
    },
  };
}

test("제보 카드에서 보낸 사람과 원문을 읽는다", () => {
  const report = readReport(REPORT_MESSAGE);
  assert.equal(report.userId, REPORTER);
  assert.equal(report.userName, "hhht_41_42918");
  assert.equal(report.quote, "방송 시작 알림이 너무 늦어요");
  assert.equal(readReport({ embeds: [{ title: "공지" }] }), null);
  assert.equal(readReport(null), null);
});

test("보낸 사람 칸·코드 블록 다듬기", () => {
  assert.deepEqual(parsePersonField(`이름 (${REPORTER})`), { userId: REPORTER, userName: "이름" });
  assert.deepEqual(parsePersonField("이름만"), { userId: "", userName: "이름만" });
  assert.equal(quoteOf("```\n본문\n```"), "본문");
  assert.equal(quoteOf("가".repeat(1200)).length, 900);
});

test("버튼과 입력창의 custom_id 가 서로 맞물린다", () => {
  const row = replyButtonRow(REPORTER);
  const button = row.toJSON().components[0];
  assert.equal(button.custom_id, `reply_report:${REPLY_BOT_TYPE}:${REPORTER}`);
  assert.equal(button.label, "💬 답변하기");
  assert.deepEqual(parseReplyId(button.custom_id), { userId: REPORTER, messageId: "" });
  // 다른 봇(스텔노트) 몫은 이 봇이 처리하지 않는다.
  assert.equal(parseReplyId(`reply_report:stelnote:${REPORTER}`), null);

  const modal = replyModalFor({ userId: REPORTER, messageId: REPORT_MESSAGE.id, quote: "원문" }).toJSON();
  assert.equal(modal.custom_id, `reply_report_modal:${REPLY_BOT_TYPE}:${REPORTER}:${REPORT_MESSAGE.id}`);
  assert.equal(modal.title, "제보 답변 보내기");
  assert.equal(modal.components[0].components[0].custom_id, "답변");
  assert.equal(modal.components[0].components[0].max_length, 1800);
  assert.deepEqual(parseReplyId(modal.custom_id, "reply_report_modal"), {
    userId: REPORTER,
    messageId: REPORT_MESSAGE.id,
  });
});

test("운영자·서버·채널만 통과한다", () => {
  assert.equal(authorize(interactionOf()).ok, true);
  assert.match(authorize(interactionOf({ user: { id: "123456789012345678" } })).reason, /운영자/);
  assert.match(authorize(interactionOf({ guildId: "999" })).reason, /서버/);
  assert.match(authorize(interactionOf({ channelId: "777" })).reason, /제보 카드/);
});

test("[💬 답변하기] 버튼은 입력창을 연다", async () => {
  const shown = [];
  const interaction = interactionOf({
    customId: `reply_report:${REPLY_BOT_TYPE}:${REPORTER}`,
    message: REPORT_MESSAGE,
    async showModal(modal) {
      shown.push(modal.toJSON());
    },
  });
  await handleReplyButton({ interaction });
  assert.equal(shown.length, 1);
  assert.equal(shown[0].custom_id, `reply_report_modal:${REPLY_BOT_TYPE}:${REPORTER}:${REPORT_MESSAGE.id}`);
  assert.equal(shown[0].components[0].components[0].placeholder, "방송 시작 알림이 너무 늦어요");
});

test("다른 사람이 버튼을 누르면 막는다", async () => {
  const replies = [];
  let opened = false;
  const interaction = interactionOf({
    user: { id: "123456789012345678" },
    customId: `reply_report:${REPLY_BOT_TYPE}:${REPORTER}`,
    message: REPORT_MESSAGE,
    async reply(payload) {
      replies.push(payload);
    },
    async showModal() {
      opened = true;
    },
  });
  await handleReplyButton({ interaction });
  assert.equal(opened, false);
  assert.match(replies[0].content, /운영자/);
  assert.equal(replies[0].ephemeral, true);
});

test("입력창 제출 → DM → 채널 기록", async () => {
  const dm = [];
  const edits = [];
  const channel = fakeMessageChannel();
  const interaction = interactionOf({
    customId: `reply_report_modal:${REPLY_BOT_TYPE}:${REPORTER}:${REPORT_MESSAGE.id}`,
    channel,
    fields: { getTextInputValue: () => "  다음 업데이트에서 바로 보내도록 고쳐 둘게요.  " },
    async deferReply() {},
    async editReply(payload) {
      edits.push(payload);
      return payload;
    },
    user: {
      id: OWNER_ID,
      async send(payload) {
        dm.push(payload);
        return { id: "dm-message" };
      },
    },
  });

  await handleReplyModal({ interaction });

  assert.equal(dm.length, 1);
  const embed = dm[0].embeds[0];
  assert.equal(embed.title, "💬 운영자 답변");
  assert.match(embed.description, /다음 업데이트에서 바로 보내도록/);
  assert.equal(embed.fields[0].value, "> 방송 시작 알림이 너무 늦어요");
  assert.match(embed.footer.text, /자동클립 수집 봇/);

  assert.equal(channel.sent.length, 1);
  assert.equal(channel.sent[0].reply.messageReference, REPORT_MESSAGE.id);
  assert.equal(channel.sent[0].embeds[0].title, "✅ 답변 전달 완료");
  assert.match(channel.sent[0].embeds[0].fields[0].value, /hhht_41_42918/);
  assert.match(edits[0].content, /답변을 DM 으로 보냈어요/);
});

test("DM 을 막아 둔 사람에게는 솔직히 알리고 기록도 남기지 않는다", async () => {
  const edits = [];
  const channel = fakeMessageChannel();
  const interaction = interactionOf({
    customId: `reply_report_modal:${REPLY_BOT_TYPE}:${REPORTER}:${REPORT_MESSAGE.id}`,
    channel,
    fields: { getTextInputValue: () => "안내드려요" },
    async deferReply() {},
    async editReply(payload) {
      edits.push(payload);
      return payload;
    },
    user: {
      id: OWNER_ID,
      async send() {
        const error = new Error("Cannot send messages to this user");
        error.code = 50007;
        error.status = 403;
        throw error;
      },
    },
  });

  await handleReplyModal({ interaction });
  assert.equal(channel.sent.length, 0);
  assert.match(edits[0].content, /DM 을 막아 두어 전달하지 못했어요/);
  assert.match(failureText({ code: 50007, status: 403 }), /DM 을 막아 두어/);
});

test("빈 답변과 너무 긴 답변은 보내지 않는다", async () => {
  const replies = [];
  const make = (text) =>
    interactionOf({
      customId: `reply_report_modal:${REPLY_BOT_TYPE}:${REPORTER}:${REPORT_MESSAGE.id}`,
      fields: { getTextInputValue: () => text },
      async reply(payload) {
        replies.push(payload);
      },
      async deferReply() {
        throw new Error("보내면 안 된다");
      },
    });

  await handleReplyModal({ interaction: make(" ") });
  await handleReplyModal({ interaction: make("가".repeat(1801)) });
  assert.match(replies[0].content, /조금 더 적어/);
  assert.match(replies[1].content, /1800자까지/);
  assert.equal(cleanAnswer(" 답변\r\n둘째 줄 "), "답변\n둘째 줄");
});

test("새 제보 카드에는 [💬 답변하기] 버튼이 붙는다", async () => {
  const sent = [];
  const client = {
    channels: {
      async fetch() {
        return {
          async send(payload) {
            sent.push(payload);
            return { id: "1" };
          },
        };
      },
    },
  };
  await sendReportToChannel({
    client,
    channelId: "1582008934456369304",
    embed: { title: "🐞 오류 제보 · 자동클립 수집 봇" },
    components: [replyButtonRow(REPORTER)],
  });
  assert.equal(sent[0].components[0].toJSON().components[0].custom_id, `reply_report:${REPLY_BOT_TYPE}:${REPORTER}`);
  assert.equal(sent[0].allowedMentions.parse.length, 0);
});

test("답변 카드와 기록 카드 모양", () => {
  const embed = answerEmbed({ quote: "첫 줄\n둘째 줄", answer: "고쳤어요", now: NOW });
  assert.equal(embed.fields[0].value, "> 첫 줄\n> 둘째 줄");
  assert.equal(embed.timestamp, new Date(NOW).toISOString());
  const note = noteEmbed({ userId: REPORTER, userName: "hhht_41_42918", answer: "고쳤어요", now: NOW });
  assert.equal(note.fields[0].value, `hhht_41_42918 (${REPORTER})`);
  assert.equal(note.fields[1].value, "자동클립 수집 봇");
});
