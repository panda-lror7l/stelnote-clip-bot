import test from "node:test";
import assert from "node:assert/strict";
import {
  REPORT_SOURCE,
  addReportRow,
  cleanReportBody,
  coolingDown,
  findReportKind,
  handleReport,
  kstDotDate,
  markCoolingDown,
  reportEmbed,
  reportTableRow,
  resetCooldowns,
} from "../src/report.js";

const TABLE = "table-id";
const CHANNEL = "1550000000000000001";
const NOW = Date.parse("2026-12-14T12:30:00.000Z");

function okJson(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

function fakeFetch({ notionStatus = 200, rows = null } = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("/children")) {
      if (String(init.method || "GET").toUpperCase() === "GET") {
        return okJson(rows || { results: [] });
      }
      return okJson({ ok: true }, notionStatus);
    }
    return okJson({ message: "not found" }, 404);
  };
  fn.calls = calls;
  return fn;
}

function fakeInteraction({ body = "클립 시점이 조금 어긋나요", kind = "bug", userId = "940763046463291472", sent = [], fail = false } = {}) {
  const state = { replied: null, deferred: null, edited: null };
  return {
    state,
    user: { id: userId, username: "yong", tag: "yong#0001" },
    guildId: "1546731361757569125",
    guild: { name: "타비 & 스텔" },
    client: {
      channels: {
        async fetch(id) {
          assert.equal(id, CHANNEL);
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
    options: {
      getString(name) {
        if (name === "내용") return body;
        if (name === "유형") return kind;
        return null;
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

const config = {
  report: { channelId: CHANNEL, notionToken: "notion-token", notionTableId: TABLE },
};

test("제보 명령어 정의 — 내용(필수)과 유형(선택)", async () => {
  const { commandDefinitions } = await import("../src/commands.js");
  const commands = commandDefinitions();
  assert.equal(commands.length, 2);
  const report = commands.find((command) => command.name === "제보");
  assert.ok(report);
  assert.equal(report.options[0].name, "내용");
  assert.equal(report.options[0].required, true);
  assert.equal(report.options[0].min_length, 5);
  assert.equal(report.options[0].max_length, 1000);
  assert.deepEqual(report.options[1].choices.map((choice) => choice.value), ["bug", "idea", "other"]);
});

test("제보 — 노션 표에 한 줄, 채널에 카드, 본인에게만 접수 안내", async () => {
  resetCooldowns();
  const sent = [];
  const fetchImpl = fakeFetch({
    rows: {
      results: [
        { id: "row-a", type: "table_row", table_row: { cells: [[{ plain_text: "2026.12.01" }]] } },
        { id: "row-empty", type: "table_row", table_row: { cells: [[], []] } },
        { id: "row-b", type: "table_row", table_row: { cells: [[{ plain_text: "2026.12.13" }]] } },
      ],
    },
  });
  const interaction = fakeInteraction({ sent });

  await handleReport({ interaction, config, fetchImpl, now: NOW });

  assert.deepEqual(interaction.state.deferred, { ephemeral: true });
  assert.match(interaction.state.edited.content, /제보 접수 완료/);

  const patch = fetchImpl.calls.find((call) => call.init && call.init.method === "PATCH");
  const body = JSON.parse(patch.init.body);
  assert.equal(body.after, "row-b");
  const cells = body.children[0].table_row.cells;
  assert.equal(cells[0][0].text.content, "2026.12.14");
  assert.equal(cells[1][0].text.content, "🐞 오류 제보");
  assert.match(cells[2][0].text.content, new RegExp(`^\\[${REPORT_SOURCE}\\] 클립 시점`));
  assert.equal(cells[3][0].text.content, "📥 접수");
  assert.match(cells[4][0].text.content, /타비 & 스텔 \(1546731361757569125\)/);
  assert.match(cells[4][0].text.content, /yong#0001 \(940763046463291472\)/);

  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].allowedMentions, { parse: [] });
  assert.match(sent[0].embeds[0].title, /오류 제보 · 자동클립 수집 봇/);
  assert.match(sent[0].embeds[0].description, /클립 시점이 조금 어긋나요/);
});

test("쿨타임 — 같은 사람은 1분 안에 다시 못 보낸다", async () => {
  resetCooldowns();
  const fetchImpl = fakeFetch();
  const first = fakeInteraction({});
  await handleReport({ interaction: first, config, fetchImpl, now: NOW });
  assert.equal(coolingDown("940763046463291472", NOW + 30 * 1000), true);

  const second = fakeInteraction({});
  const callsBefore = fetchImpl.calls.length;
  await handleReport({ interaction: second, config, fetchImpl, now: NOW + 30 * 1000 });
  assert.match(second.state.replied.content, /60초에 한 번/);
  assert.equal(second.state.deferred, null);
  assert.equal(fetchImpl.calls.length, callsBefore);

  assert.equal(coolingDown("940763046463291472", NOW + 61 * 1000), false);
  markCoolingDown("1", NOW);
  resetCooldowns();
  assert.equal(coolingDown("1", NOW), false);
});

test("내용이 짧으면 보내지 않는다", async () => {
  resetCooldowns();
  const fetchImpl = fakeFetch();
  const interaction = fakeInteraction({ body: "짧" });
  await handleReport({ interaction, config, fetchImpl, now: NOW });
  assert.match(interaction.state.replied.content, /5자 이상/);
  assert.equal(fetchImpl.calls.length, 0);
});

test("설정이 비어 있으면 연결 안 됨을 알린다", async () => {
  resetCooldowns();
  const interaction = fakeInteraction({});
  await handleReport({ interaction, config: { report: {} }, fetchImpl: fakeFetch(), now: NOW });
  assert.match(interaction.state.replied.content, /아직 연결되지 않았어요/);
});

test("노션이 실패해도 채널로 갔으면 접수로 본다", async () => {
  resetCooldowns();
  const sent = [];
  const interaction = fakeInteraction({ sent, kind: "idea" });
  await handleReport({ interaction, config, fetchImpl: fakeFetch({ notionStatus: 500 }), now: NOW });
  assert.match(interaction.state.edited.content, /제보 접수 완료/);
  assert.match(interaction.state.edited.content, /일부가 늦게 도착할 수 있어요/);
  assert.equal(sent.length, 1);
});

test("둘 다 실패하면 다시 보내 달라고 하고 쿨타임을 잡지 않는다", async () => {
  resetCooldowns();
  const interaction = fakeInteraction({ fail: true });
  const logs = [];
  await handleReport({
    interaction,
    config,
    fetchImpl: fakeFetch({ notionStatus: 500 }),
    now: NOW,
    log: (line) => logs.push(line),
  });
  assert.match(interaction.state.edited.content, /다시 한 번 보내/);
  assert.equal(coolingDown("940763046463291472", NOW), false);
  assert.equal(logs.length, 1);
});

test("유형을 비우면 기타 문의", async () => {
  resetCooldowns();
  const fetchImpl = fakeFetch();
  const interaction = fakeInteraction({ kind: null });
  await handleReport({ interaction, config, fetchImpl, now: NOW });
  const patch = fetchImpl.calls.find((call) => call.init && call.init.method === "PATCH");
  assert.equal(JSON.parse(patch.init.body).children[0].table_row.cells[1][0].text.content, "✉️ 기타 문의");
});

test("표 줄 만들기 — 접수일·출처·길이 제한", () => {
  const kind = findReportKind("bug");
  const row = reportTableRow({
    kind,
    body: "가".repeat(400),
    user: { id: "1", username: "u" },
    guild: {},
    now: NOW,
  });
  assert.equal(row[2][0].text.content.length, 260);
  assert.equal(row[4][0].text.content, "디스코드 /제보 · DM · u (1)");
  assert.equal(kstDotDate(Date.parse("2026-12-14T15:30:00.000Z")), "2026.12.15");
  assert.equal(findReportKind("없는값").value, "other");
  assert.equal(cleanReportBody("  a\r\n\r\n\r\n\r\nb  "), "a\n\n\nb");
  const embed = reportEmbed({ kind, body: "```위험```", user: { id: "1", username: "u" }, guild: {}, now: NOW });
  assert.match(embed.description, /'''위험'''/);
});

test("노션 표 추가는 after 없이도 보낸다", async () => {
  const fetchImpl = fakeFetch();
  const result = await addReportRow({
    report: { notionToken: "t", notionTableId: TABLE },
    row: reportTableRow({ kind: findReportKind("other"), body: "테스트", user: null, guild: {}, now: NOW }),
    fetchImpl,
  });
  assert.equal(result.ok, true);
  const patch = fetchImpl.calls.find((call) => call.init && call.init.method === "PATCH");
  assert.equal(JSON.parse(patch.init.body).after, undefined);
});
