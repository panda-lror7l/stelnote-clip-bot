// HTTP 상태 서버 — 디스코드 토큰이 없어도 이 서버는 계속 열려 있다.
//
//   GET  /            사람이 보는 상태 화면
//   GET  /health      기계가 보는 상태(JSON)
//   GET  /highlights  최근 하이라이트(JSON) — ?member=tabi&limit=10&since=2026-12-14
//   GET  /live-stats  방송 중인 멤버의 지금 채팅 화력(JSON) — ?member=tabi
//   GET  /events      최근 서버 변동 기록(공개 JSON) — ?limit=50 · 실행자·길드 id 없이 이름·종류·요약·시각만
//   POST /broadcast   구독 서버 전체 공지 (시크릿 필요) — 개인 봇 /클립서버공지 가 부른다

import http from "node:http";
import { findMember } from "./members.js";
import { videoUrl } from "./chzzk.js";
import { kstDate, kstDateTime, stamp, humanDuration, clampInt, oneLine } from "./util.js";
import { runBroadcast, readBroadcastSecret, secretMatches, BROADCAST_BODY_MAX } from "./broadcast.js";
import { publicEvents, PUBLIC_EVENT_LIMIT } from "./events.js";

function json(res, status, body) {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(text);
}

function escapeHtml(text) {
  return String(text == null ? "" : text).replace(/[&<>"']/g, (ch) => {
    if (ch === "&") return "&amp;";
    if (ch === "<") return "&lt;";
    if (ch === ">") return "&gt;";
    if (ch === '"') return "&quot;";
    return "&#39;";
  });
}

function sessionView(session) {
  const member = findMember(session.memberId);
  return {
    id: session.id,
    member: session.memberId,
    memberName: member ? member.name : session.memberName,
    title: session.title,
    openAt: session.openAt,
    endAt: session.endAt,
    durationMin: session.endAt ? Math.round((Number(session.endAt) - Number(session.openAt)) / 60000) : 0,
    chat: Number(session.chat) || 0,
    videoNo: Number(session.videoNo) || 0,
    url: session.videoNo ? videoUrl(session.videoNo, 0) : "",
    peaks: (session.peaks || []).map((peak) => ({
      offsetSec: peak.offsetSec,
      at: stamp(peak.offsetSec),
      reason: peak.reason,
      count: peak.count,
      ratio: Number(peak.ratio) || 0,
      perMin: Number(peak.perMin) || 0,
      keywords: Array.isArray(peak.keywords) ? peak.keywords : [],
      ...(peak.stageName ? { stageName: peak.stageName } : {}),
      url: session.videoNo ? videoUrl(session.videoNo, peak.offsetSec) : "",
    })),
    // 🎤 콘서트 무대·멤버 등장 감지 시점(공식 채널 세션)
    stages: (Array.isArray(session.stages) ? session.stages : []).map((row) => ({
      offsetSec: row.offsetSec,
      at: stamp(row.offsetSec),
      memberId: row.memberId,
      memberName: row.memberName,
      mentions: Number(row.mentions) || 0,
      url: session.videoNo ? videoUrl(session.videoNo, row.offsetSec) : "",
    })),
  };
}

function healthBody(ctx) {
  const memory = process.memoryUsage();
  const status = ctx.collector.status();
  const stats = ctx.store.stats();
  return {
    ok: true,
    version: ctx.config.version,
    uptimeSec: Math.round((Date.now() - ctx.startedAt) / 1000),
    now: new Date().toISOString(),
    memory: {
      rssMb: Number((memory.rss / 1048576).toFixed(1)),
      heapUsedMb: Number((memory.heapUsed / 1048576).toFixed(1)),
    },
    collector: {
      running: status.running,
      members: status.members.length,
      // 채팅 웹소켓이 실제로 붙어 있는 멤버 수 — /대시보드 가 이 값을 봅니다.
      connected: status.members.filter((row) => row && row.connected).length,
      live: status.live.length,
      liveNames: status.live.map((m) => m.name),
      polls: status.polls,
      lastPollAt: status.lastPollAt,
      lastPollError: status.lastPollError,
    },
    store: stats,
    discord: Boolean(ctx.discordReady && ctx.discordReady()),
    discordLogin: ctx.discordStatus ? ctx.discordStatus() : null,
  };
}

function highlightsBody(ctx, url) {
  const memberParam = String(url.searchParams.get("member") || "").trim();
  const member = memberParam ? findMember(memberParam) : null;
  const limit = clampInt(url.searchParams.get("limit"), 1, 50, 10);
  const sinceParam = String(url.searchParams.get("since") || "").trim();
  const since = /^\d{4}-\d{2}-\d{2}$/.test(sinceParam) ? Date.parse(`${sinceParam}T00:00:00+09:00`) : 0;

  const sessions = ctx.store
    .recent({ memberId: member ? member.id : "", limit: 400, since })
    .filter((s) => s.videoNo)
    .slice(0, limit)
    .map(sessionView);

  return { ok: true, member: member ? member.id : "", count: sessions.length, sessions };
}

function eventsBody(ctx, url) {
  const asked = url.searchParams.get("limit");
  const limit = asked === null || asked === "" ? PUBLIC_EVENT_LIMIT : clampInt(asked, 1, PUBLIC_EVENT_LIMIT, PUBLIC_EVENT_LIMIT);
  const rows = ctx.store && typeof ctx.store.events === "function" ? ctx.store.events({ limit }) : [];
  const events = publicEvents(rows, { limit });
  return { ok: true, count: events.length, events };
}

function liveStatsBody(ctx, url) {
  const memberParam = String(url.searchParams.get("member") || "").trim();
  const stats = ctx.collector.liveStats();
  if (!memberParam) return { status: 200, body: stats };

  const member = findMember(memberParam);
  if (!member) return { status: 400, body: { ok: false, error: "unknown_member", member: memberParam } };

  const members = stats.members.filter((row) => row.member === member.id);
  return { status: 200, body: { ...stats, member: member.id, liveCount: members.length, members } };
}

function pageBody(ctx) {
  const body = healthBody(ctx);
  const recent = ctx.store
    .recent({ limit: 20 })
    .filter((s) => s.videoNo)
    .slice(0, 6)
    .map(sessionView);

  const liveRows = body.collector.liveNames.length
    ? ctx.collector
        .liveMembers()
        .map(
          (m) =>
            `<tr><td>${escapeHtml(m.name)}</td><td>${escapeHtml(m.title || "방송 중")}</td><td class="num">${Number(
              m.viewers || 0
            ).toLocaleString("ko-KR")}</td></tr>`
        )
        .join("")
    : `<tr><td colspan="3" class="muted">지금 켜져 있는 방송이 없어요.</td></tr>`;

  const recentRows = recent.length
    ? recent
        .map((s) => {
          const peaks = s.peaks
            .slice(0, 3)
            .map(
              (p) =>
                `<a href="${escapeHtml(p.url)}" target="_blank" rel="noreferrer">${escapeHtml(
                  p.at
                )}</a> <span class="muted">${escapeHtml(p.reason)}</span>`
            )
            .join("<br>");
          return `<tr><td>${escapeHtml(s.memberName)}</td><td>${escapeHtml(
            s.title || "방송"
          )}</td><td>${escapeHtml(kstDateTime(s.openAt))}</td><td class="num">${s.durationMin}분</td><td>${peaks}</td></tr>`;
        })
        .join("")
    : `<tr><td colspan="5" class="muted">아직 하이라이트가 없어요. 방송이 끝나고 다시보기가 올라오면 채워져요.</td></tr>`;

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="60">
<title>스텔노트 클립봇 · 상태</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px 20px 48px; background: #12141a; color: #e7e9ee;
         font-family: "Pretendard", -apple-system, BlinkMacSystemFont, "Segoe UI", "Malgun Gothic", sans-serif; }
  main { max-width: 940px; margin: 0 auto; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .sub { color: #8b93a7; font-size: 13px; margin-bottom: 22px; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin-bottom: 26px; }
  .card { background: #1a1d26; border: 1px solid #262b36; border-radius: 12px; padding: 14px 16px; }
  .card .k { color: #8b93a7; font-size: 12px; margin-bottom: 6px; }
  .card .v { font-size: 20px; font-weight: 600; }
  h2 { font-size: 15px; color: #b9c0d0; margin: 26px 0 10px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid #232833; vertical-align: top; }
  th { color: #8b93a7; font-weight: 500; font-size: 12px; }
  td.num { text-align: right; font-variant-numeric: tabular-nums; }
  a { color: #93c5fd; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .muted { color: #6f778a; }
  footer { margin-top: 30px; color: #5d6577; font-size: 12px; }
</style>
</head>
<body>
<main>
  <h1>스텔노트 클립봇</h1>
  <div class="sub">치지직 채팅 화력으로 다시보기 하이라이트 시점을 찾아 디스코드로 보내는 개인용 봇 · 비공식 팬 도구</div>
  <div class="cards">
    <div class="card"><div class="k">감시 인원</div><div class="v">${body.collector.members}명</div></div>
    <div class="card"><div class="k">방송 중</div><div class="v">${body.collector.live}명</div></div>
    <div class="card"><div class="k">저장된 방송</div><div class="v">${body.store.sessions}</div></div>
    <div class="card"><div class="k">하이라이트</div><div class="v">${body.store.withVideo}</div></div>
    <div class="card"><div class="k">실시간 알림</div><div class="v">${Number(body.store.realtime) || 0}</div></div>
    <div class="card"><div class="k">메모리</div><div class="v">${body.memory.rssMb}MB</div></div>
    <div class="card"><div class="k">디스코드</div><div class="v">${body.discord ? "연결" : "대기"}</div>${
      body.discord || !body.discordLogin || !body.discordLogin.loginAttempts
        ? ""
        : `<div class="muted" style="font-size:11px;margin-top:4px">재시도 ${body.discordLogin.loginAttempts}회</div>`
    }</div>
  </div>
  <h2>지금 방송 중</h2>
  <table><thead><tr><th>멤버</th><th>방송</th><th class="num">시청자</th></tr></thead><tbody>${liveRows}</tbody></table>
  <h2>최근 하이라이트</h2>
  <table><thead><tr><th>멤버</th><th>방송</th><th>시작</th><th class="num">길이</th><th>피크</th></tr></thead><tbody>${recentRows}</tbody></table>
  <footer>마지막 확인 ${body.collector.lastPollAt ? escapeHtml(kstDateTime(body.collector.lastPollAt)) : "아직"} ·
  가동 ${humanDuration(body.uptimeSec) || "0초"} · <a href="/health">상태 JSON</a> · <a href="/live-stats">실시간 화력 JSON</a> · <a href="/highlights">하이라이트 JSON</a> · <a href="/events">서버 변동 기록 JSON</a></footer>
</main>
</body>
</html>`;
}

/** 본문을 읽는다. 너무 크면 잘라 읽지 않고 그 자리에서 거절한다. */
function readBody(req, max = BROADCAST_BODY_MAX) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > max) {
        done = true;
        reject(Object.assign(new Error("body_too_large"), { code: "body_too_large" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (error) => {
      if (done) return;
      done = true;
      reject(error);
    });
  });
}

/**
 * POST /broadcast — 시크릿을 확인하고 공지를 보낸다.
 * 시크릿이 없거나 틀리면 401, 서버에 시크릿이 아직 없으면 503(broadcast_disabled).
 */
async function handleBroadcast(req, res, ctx) {
  const expected = String((ctx.config && ctx.config.broadcastSecret) || "").trim();
  if (!expected) return json(res, 503, { ok: false, error: "broadcast_disabled" });

  const given = readBroadcastSecret(req.headers || {});
  if (!given || !secretMatches(given, expected)) {
    return json(res, 401, { ok: false, error: "unauthorized" });
  }

  let raw = "";
  try {
    raw = await readBody(req);
  } catch (error) {
    const tooLarge = (error && error.code) === "body_too_large";
    return json(res, tooLarge ? 413 : 400, { ok: false, error: tooLarge ? "body_too_large" : "bad_body" });
  }

  let body = {};
  if (raw.trim()) {
    try {
      body = JSON.parse(raw);
    } catch (error) {
      return json(res, 400, { ok: false, error: "bad_json" });
    }
  }
  if (!body || typeof body !== "object") return json(res, 400, { ok: false, error: "bad_json" });

  const client = typeof ctx.getClient === "function" ? ctx.getClient() : null;
  const out = await runBroadcast({
    client,
    store: ctx.store,
    title: body.title,
    content: body.content,
    dryRun: body.dryRun === true,
    log: ctx.log,
  });
  if (ctx.log && out.body && out.body.ok && out.body.dryRun !== true) {
    ctx.log(`[broadcast] 공지 발송 — ${out.body.sent}/${out.body.total}곳`);
  }
  return json(res, out.status, out.body);
}

async function handleRequest(req, res, ctx) {
  let url;
  try {
    url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  } catch (e) {
    return json(res, 400, { ok: false, error: "bad_request" });
  }

  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path === "/broadcast") {
    if (req.method !== "POST") return json(res, 405, { ok: false, error: "method_not_allowed" });
    return handleBroadcast(req, res, ctx);
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    return json(res, 405, { ok: false, error: "method_not_allowed" });
  }

  if (path === "/health") return json(res, 200, healthBody(ctx));
  if (path === "/events") return json(res, 200, eventsBody(ctx, url));
  if (path === "/highlights") return json(res, 200, highlightsBody(ctx, url));
  if (path === "/live-stats") {
    const result = liveStatsBody(ctx, url);
    return json(res, result.status, result.body);
  }
  if (path === "/" || path === "/status") {
    const html = pageBody(ctx);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(html);
  }
  if (path === "/favicon.ico") {
    res.writeHead(204);
    return res.end();
  }
  return json(res, 404, { ok: false, error: "not_found" });
}

export function createHttpServer(ctx) {
  const server = http.createServer((req, res) => {
    Promise.resolve()
      .then(() => handleRequest(req, res, ctx))
      .catch((error) => {
        if (ctx.log) ctx.log(`[http] 처리 실패 — ${error && error.message ? error.message : error}`);
        try {
          json(res, 500, { ok: false, error: "internal_error" });
        } catch (e) {
          // 이미 응답했으면 그만.
        }
      });
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 20000;
  return server;
}


