import test from "node:test";
import assert from "node:assert/strict";
import {
  agoText,
  dashboardEmbed,
  dashboardMessage,
  problemsOf,
  REPORT_BUTTON_ID,
  REPORT_MODAL_ID,
  reportButtonRow,
  uptimeText,
} from "../src/dashboard.js";
import { dashboardReportModal, handleDashboardReport, resetCooldowns } from "../src/report.js";

const NOW = Date.parse("2026-12-15T01:00:00.000Z");

const healthyStatus = {
  running: true,
  polls: 120,
  lastPollAt: NOW - 12 * 1000,
  lastPollError: "",
  live: [{ id: "tabi", name: "아라하시 타비" }],
  members: [
    { id: "tabi", name: "아라하시 타비", connected: true },
    { id: "hina", name: "시라유키 히나", connected: false },
    { id: "rin", name: "아오쿠모 린", connected: false },
  ],
};

const healthyStats = { sessions: 31, withVideo: 12, realtime: 7, guilds: 1 };

function healthyInput(extra = {}) {
  return {
    status: healthyStatus,
    memory: { rssMb: 92.5, heapUsedMb: 40 },
    uptimeSec: 3 * 86400 + 4 * 3600,
    discord: true,
    stats: healthyStats,
    guilds: 1,
    now: NOW,
    limitMb: 256,
    pollMs: 60000,
    ...extra,
  };
}

test("건강하면 초록 카드 — 치지직 연결·메모리·가동 시간", () => {
  const message = dashboardMessage(healthyInput());
  const embed = message.embeds[0];

  assert.equal(embed.title, "🟢 자동클립 수집 봇은 건강해요!");
  assert.match(embed.description, /실시간 화력 감지와 다시보기 하이라이트가 정상 가동 중이에요/);
  assert.deepEqual(message.components, [], "건강할 때는 제보 버튼을 붙이지 않는다");
  const fields = Object.fromEntries(embed.fields.map((field) => [field.name, field.value]));
  assert.match(fields["📡 치지직 연결"], /방송 중 \*\*1명\*\* \(아라하시 타비\) · 채팅 연결 1\/1/);
  assert.equal(fields["📍 마지막 확인"], "12초 전");
  assert.match(fields["🧠 메모리"], /RSS 92\.5MB \/ 256MB \(36%\)/);
  assert.equal(fields["⏱ 가동 시간"], "3일 4시간");
  assert.match(fields["🤖 디스코드"], /연결 · 서버 1곳/);
  assert.match(fields["💾 기록"], /저장된 방송 31개 · 하이라이트 12개 · 실시간 알림 7회/);
});

test("방송 중인데 채팅이 안 붙었으면 경고 + 제보 버튼", () => {
  const status = {
    ...healthyStatus,
    live: [{ id: "tabi", name: "아라하시 타비" }, { id: "hina", name: "시라유키 히나" }],
    members: [
      { id: "tabi", name: "아라하시 타비", connected: true },
      { id: "hina", name: "시라유키 히나", connected: false },
    ],
  };
  const message = dashboardMessage(healthyInput({ status }));

  assert.equal(message.embeds[0].title, "⚠️ 실시간 연결에 지연이 있어요");
  assert.match(message.embeds[0].description, /가운데 1명만 채팅에 붙어 있어요/);
  assert.equal(message.components.length, 1);
  assert.equal(message.components[0].components[0].custom_id, REPORT_BUTTON_ID);
  assert.equal(message.components[0].components[0].label, "📩 개발자에게 제보하기");
});

test("수집기·디스코드가 멈추면 문제로 잡는다", () => {
  const problems = problemsOf({
    status: { ...healthyStatus, running: false },
    memoryMb: 40,
    discord: false,
    now: NOW,
  });
  assert.ok(problems.some((line) => line.includes("수집기가 멈춰 있어요")));
  assert.ok(problems.some((line) => line.includes("디스코드 연결이 끊겨 있어요")));
});

test("폴링이 밀리면 몇 분 전인지와 함께 경고", () => {
  const problems = problemsOf({
    status: { ...healthyStatus, lastPollAt: NOW - 20 * 60 * 1000 },
    memoryMb: 40,
    discord: true,
    now: NOW,
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /마지막 확인이 20분 전예요/);
});

test("메모리가 한도의 85%를 넘으면 경고", () => {
  const problems = problemsOf({ status: healthyStatus, memoryMb: 230, limitMb: 256, discord: true, now: NOW });
  assert.match(problems[0], /한도\(256MB\)의 90%/);
  assert.equal(dashboardEmbed(healthyInput({ memory: { rssMb: 200 } })).title, "🟢 자동클립 수집 봇은 건강해요!");
});

test("치지직 확인 오류는 그대로 보여 준다", () => {
  const problems = problemsOf({
    status: { ...healthyStatus, lastPollError: "fetch failed" },
    memoryMb: 40,
    discord: true,
    now: NOW,
  });
  assert.match(problems[0], /치지직 확인 중 오류가 있었어요 — fetch failed/);
});

test("짧은 글 helpers — 가동 시간과 경과", () => {
  assert.equal(uptimeText(42), "42초");
  assert.equal(uptimeText(3 * 3600 + 12 * 60), "3시간 12분");
  assert.equal(uptimeText(50 * 3600), "2일 2시간");
  assert.equal(agoText(8 * 1000), "8초 전");
  assert.equal(agoText(3 * 3600 * 1000), "3시간 전");
});

test("제보 버튼은 회색 버튼 한 줄", () => {
  const row = reportButtonRow();
  assert.equal(row.type, 1);
  assert.equal(row.components[0].type, 2);
  assert.equal(row.components[0].style, 2);
});

test("대시보드 제보 모달 — 5~1000자 한 줄 입력", () => {
  const modal = dashboardReportModal();
  assert.equal(modal.custom_id, REPORT_MODAL_ID);
  assert.equal(modal.title, "개발자에게 제보하기");
  const input = modal.components[0].components[0];
  assert.equal(input.type, 4);
  assert.equal(input.custom_id, "내용");
  assert.equal(input.min_length, 5);
  assert.equal(input.max_length, 1000);
  assert.equal(input.required, true);
});

function modalInteraction(value, { userId = "940763046463291472", sent = [], fail = false } = {}) {
  const state = { replied: null, deferred: null, edited: null };
  return {
    state,
    user: { id: userId, username: "yong", tag: "yong#0001" },
    guildId: "1546731361757569125",
    guild: { name: "타비 & 스텔" },
    fields: { getTextInputValue: (name) => (name === "내용" ? value : "") },
    client: {
      channels: {
        async fetch() {
          if (fail) throw new Error("missing access");
          return {
            async send(payload) {
              sent.push(payload);
              return { id: "message-1" };
            },
          };
        },
      },
    },
    async reply(payload) {
      state.replied = payload;
    },
    async deferReply(payload) {
      state.deferred = payload;
    },
    async editReply(payload) {
      state.edited = payload;
    },
  };
}

const config = { report: { channelId: "1550000000000000001", notionToken: "notion-token", notionTableId: "table-id" } };

function okJson(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}

test("모달로 보낸 제보가 노션 표·운영자 채널로 간다", async () => {
  resetCooldowns();
  const sent = [];
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET" });
    if (String(url).includes("/children")) {
      return (init.method || "GET").toUpperCase() === "GET" ? okJson({ results: [] }) : okJson({ ok: true });
    }
    return okJson({}, 404);
  };
  const interaction = modalInteraction("대시보드에 지연 표시가 계속 떠요", { sent });

  await handleDashboardReport({ interaction, config, fetchImpl, now: NOW });

  assert.equal(interaction.state.deferred.ephemeral, true);
  assert.match(interaction.state.edited.content, /✅ 제보 접수 완료 — 🐞 오류 제보/);
  assert.equal(sent.length, 1, "운영자 채널에 카드 1장");
  assert.match(sent[0].embeds[0].description, /대시보드에 지연 표시가 계속 떠요/);
  assert.ok(calls.some((call) => call.url.includes("api.notion.com")), "노션 표에도 한 줄");
});

test("모달 제보도 1분 쿨타임을 지킨다", async () => {
  resetCooldowns();
  const fetchImpl = async (url, init = {}) =>
    String(url).includes("/children")
      ? (init.method || "GET").toUpperCase() === "GET"
        ? okJson({ results: [] })
        : okJson({ ok: true })
      : okJson({}, 404);
  const sent = [];
  const first = modalInteraction("첫 번째 제보입니다", { sent });
  await handleDashboardReport({ interaction: first, config, fetchImpl, now: NOW });
  const second = modalInteraction("두 번째 제보입니다", { sent });
  await handleDashboardReport({ interaction: second, config, fetchImpl, now: NOW + 5000 });
  assert.match(second.state.replied.content, /60초에 한 번/);
});
