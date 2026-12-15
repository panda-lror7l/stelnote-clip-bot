// /대시보드 — 수집기·치지직 연결·메모리·가동 시간을 한 장으로.
//
//   · 치지직 채팅 웹소켓이 방송 중인 멤버마다 붙어 있는지
//   · 마지막으로 방송 상태를 확인한 시각(폴링이 밀리면 경고)
//   · 메모리(RSS)와 이 서버의 한도(기본 256MB), 가동 시간
//   · 디스코드 연결과 저장된 방송·하이라이트 숫자
// 하나라도 어긋나면 "실시간 연결에 지연이 있어요" 로 바꾸고 [📩 개발자에게 제보하기] 버튼을 답니다.

export const REPORT_BUTTON_ID = "report_from_dashboard";
export const REPORT_MODAL_ID = "report_from_dashboard_modal";
/** 슬래시 커맨드 이름 — 등록(commands.js)과 처리(discord.js)가 같은 값을 본다. */
export const DASHBOARD_NAME = "대시보드";

/** SillyDev 무료 서버 메모리 한도 — 넘어가면 컨테이너가 죽습니다. */
export const DEFAULT_LIMIT_MB = 256;
/** 이 비율을 넘으면 경고. */
export const MEMORY_WARN_RATIO = 0.85;
/** 마지막 확인이 폴링 주기의 이만큼 넘게 비면 밀린 것으로 본다. */
export const POLL_STALE_FACTOR = 4;
export const POLL_STALE_MIN_MS = 5 * 60 * 1000;

const FOOTER = { text: "스텔노트 클립봇 · 비공식 팬 도구" };
const COLOR = { ok: 0x57f287, warn: 0xfee75c };

function comma(value) {
  return Number(value || 0).toLocaleString("en-US");
}

/** 12345678초 -> "142일 22시간" / "3시간 12분". */
export function uptimeText(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (total < 60) return `${total}초`;
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days) return `${days}일 ${hours}시간`;
  if (hours) return `${hours}시간 ${minutes}분`;
  return `${minutes}분`;
}

/** 밀리초 차이 -> "12초 전" / "7분 전". */
export function agoText(ms) {
  const diff = Math.max(0, Math.floor(Number(ms) || 0));
  if (diff < 1000) return "방금";
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return `${seconds}초 전`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  return `${Math.floor(hours / 24)}일 전`;
}

/**
 * 지금 상태에서 문제만 골라냅니다. 비어 있으면 건강한 상태입니다.
 * @returns {string[]}
 */
export function problemsOf({ status, memoryMb, limitMb = DEFAULT_LIMIT_MB, discord, now, pollMs = 60000 } = {}) {
  const problems = [];
  const collector = status || {};

  if (!collector.running) problems.push("수집기가 멈춰 있어요 — 방송 감시가 돌지 않고 있어요.");
  if (!discord) problems.push("디스코드 연결이 끊겨 있어요 — 알림이 나가지 않아요.");

  const polls = Number(collector.polls) || 0;
  const lastPollAt = Number(collector.lastPollAt) || 0;
  const staleMs = Math.max(POLL_STALE_MIN_MS, Number(pollMs) * POLL_STALE_FACTOR);
  if (polls > 0 && lastPollAt && Number(now) - lastPollAt > staleMs) {
    problems.push(`마지막 확인이 ${agoText(Number(now) - lastPollAt)}예요 — 치지직 확인이 밀리고 있어요.`);
  }
  if (collector.lastPollError) {
    problems.push(`치지직 확인 중 오류가 있었어요 — ${String(collector.lastPollError).slice(0, 120)}`);
  }

  const live = Array.isArray(collector.live) ? collector.live.length : 0;
  const connected = (Array.isArray(collector.members) ? collector.members : []).filter((row) => row && row.connected).length;
  if (live > 0 && connected < live) {
    problems.push(`방송 중인 ${live}명 가운데 ${connected}명만 채팅에 붙어 있어요 — 실시간 감지가 비어요.`);
  }

  const ratio = limitMb > 0 ? Number(memoryMb) / Number(limitMb) : 0;
  if (ratio >= MEMORY_WARN_RATIO) {
    problems.push(`메모리가 한도(${limitMb}MB)의 ${Math.round(ratio * 100)}%예요 — 곧 멈출 수 있어요.`);
  }
  return problems;
}

/** 제보 버튼 한 줄. */
export function reportButtonRow() {
  return {
    type: 1,
    components: [
      { type: 2, style: 2, custom_id: REPORT_BUTTON_ID, label: "📩 개발자에게 제보하기" },
    ],
  };
}

/**
 * /대시보드 임베드.
 * @param {{status:object, memory:object, uptimeSec:number, discord:boolean, stats:object, guilds:number, now:number, limitMb:number, pollMs:number}} input
 */
export function dashboardEmbed({
  status = {},
  memory = {},
  uptimeSec = 0,
  discord = false,
  stats = {},
  guilds = 0,
  now = Date.now(),
  limitMb = DEFAULT_LIMIT_MB,
  pollMs = 60000,
} = {}) {
  const memoryMb = Number(memory.rssMb) || 0;
  const problems = problemsOf({ status, memoryMb, limitMb, discord, now, pollMs });
  const healthy = problems.length === 0;

  const live = Array.isArray(status.live) ? status.live : [];
  const liveNames = live.map((row) => row && row.name).filter(Boolean);
  const connected = (Array.isArray(status.members) ? status.members : []).filter((row) => row && row.connected).length;
  const monitored = (Array.isArray(status.members) ? status.members : []).length;

  const linkLine = live.length
    ? `방송 중 **${live.length}명** (${liveNames.join(", ")}) · 채팅 연결 ${connected}/${live.length}`
    : `지금 방송 없음 · 감시 ${monitored}명`;

  const fields = [
    { name: "📡 치지직 연결", value: linkLine, inline: false },
    {
      name: "📍 마지막 확인",
      value: status.lastPollAt ? agoText(Number(now) - Number(status.lastPollAt)) : "아직 확인 전",
      inline: true,
    },
    {
      name: "🧠 메모리",
      value: `RSS ${memoryMb}MB / ${limitMb}MB (${Math.round((memoryMb / Math.max(1, limitMb)) * 100)}%)`,
      inline: true,
    },
    { name: "⏱ 가동 시간", value: uptimeText(uptimeSec), inline: true },
    { name: "🤖 디스코드", value: discord ? `연결 · 서버 ${comma(guilds)}곳` : "연결 대기 중", inline: true },
    {
      name: "💾 기록",
      value: `저장된 방송 ${comma(stats.sessions)}개 · 하이라이트 ${comma(stats.withVideo)}개 · 실시간 알림 ${comma(stats.realtime)}회`,
      inline: false,
    },
  ];

  if (healthy) {
    return {
      title: "🟢 자동클립 수집 봇은 건강해요!",
      description: "실시간 화력 감지와 다시보기 하이라이트가 정상 가동 중이에요.",
      color: COLOR.ok,
      fields,
      footer: FOOTER,
    };
  }

  return {
    title: "⚠️ 실시간 연결에 지연이 있어요",
    description: [
      "지금 이런 부분이 평소와 달라요.",
      "",
      ...problems.map((line) => `· ${line}`),
      "",
      "잠시 뒤 다시 눌러 보고, 계속 이러면 아래 버튼으로 알려 주세요.",
    ].join("\n"),
    color: COLOR.warn,
    fields,
    footer: FOOTER,
  };
}

/** /대시보드 응답 묶음 — 카드와(문제가 있을 때만) 제보 버튼. */
export function dashboardMessage(input = {}) {
  const embed = dashboardEmbed(input);
  const warn = problemsOf({
    status: input.status,
    memoryMb: Number(input.memory && input.memory.rssMb) || 0,
    limitMb: input.limitMb,
    discord: input.discord,
    now: input.now,
    pollMs: input.pollMs,
  }).length > 0;
  return { embeds: [embed], components: warn ? [reportButtonRow()] : [] };
}
