// /다른시점 — 날짜·시간 검증과 시점 변환(순수 함수, 정수 초 연산만).
//   targetSec = targetAnchor + (sourceSec - sourceAnchor)
//   모든 값은 초 단위 정수. 범위는 0 이상, 영상 길이 미만.

export const STATUS_LABELS = {
  verified: "보정 완료",
  estimated: "예상 시점",
  pending: "보정 대기",
};

export const NO_RANGE_TEXT = "해당 구간 없음";
export const CHZZK_VIDEO_BASE = "https://chzzk.naver.com/video/";

const KST_OFFSET_MS = 9 * 3600 * 1000;

// 날짜 입력으로 받는 모양 — 2026.12.25 / 2026-12-25 / 2026/12/25 / 26.12.25 / 20261225.
const DATE_INPUT_PATTERNS = [
  /^(\d{4})[.\-/](\d{2})[.\-/](\d{2})$/,
  /^(\d{2})[.\-/](\d{2})[.\-/](\d{2})$/,
  /^(\d{4})(\d{2})(\d{2})$/,
];

function readDateParts(text) {
  const compact = text.match(DATE_INPUT_PATTERNS[2]);
  if (compact) return { year: Number(compact[1]), month: Number(compact[2]), day: Number(compact[3]) };
  const short = text.match(DATE_INPUT_PATTERNS[1]);
  if (short) return { year: 2000 + Number(short[1]), month: Number(short[2]), day: Number(short[3]) };
  const full = text.match(DATE_INPUT_PATTERNS[0]);
  if (full) return { year: Number(full[1]), month: Number(full[2]), day: Number(full[3]) };
  return null;
}

/** 입력한 글자가 날짜 모양에 맞는지(달력에 있는 날인지는 따로). */
export function isDateInputFormat(value) {
  return readDateParts(String(value == null ? "" : value).trim()) !== null;
}

/** 날짜 입력 — `2026.12.25`, `2026-12-25`, `2026/12/25`, `20261225`, `26.12.25` 를 받아
 *  실제 달력 날짜인지까지 확인합니다. 잘못되면 null, 맞으면 `key: "YYYY.MM.DD"`. */
export function parseDate(value) {
  const text = String(value == null ? "" : value).trim();
  const parts = readDateParts(text);
  if (!parts) return null;
  const { year, month, day } = parts;
  if (year < 2000 || year > 2100) return null;
  if (month < 1 || month > 12) return null;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > lastDay) return null;
  const pad = (number) => String(number).padStart(2, "0");
  return { year, month, day, key: `${year}.${pad(month)}.${pad(day)}` };
}

// 디스코드는 서버에 숫자 이름 이모지(예: `22`)가 있으면 `01:22:32` 의 `:22:` 를 커스텀 이모지 토큰
// `01<:22:1445450752121114725>32` 로 바꿔 보냅니다. 숫자 이름만 원래 `:NN:` 표기로 되돌립니다.
const TIME_EMOJI_RE = /<a?:(\d{1,2}):\d+>/g;

/** 시간 입력에 섞인 디스코드 숫자 이모지 토큰(`<:22:...>`)을 `:22:` 로 되돌립니다. */
export function normalizeTimeInput(value) {
  return String(value == null ? "" : value).replace(TIME_EMOJI_RE, ":$1:");
}

/** `HH:MM:SS` — 00~23시, 00~59분·초. 잘못되면 null, 맞으면 정수 초. */
export function parseTime(value) {
  const text = normalizeTimeInput(value).trim();
  const match = text.match(/^(\d{2}):(\d{2}):(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  return hour * 3600 + minute * 60 + second;
}

/** 정수 초 → `HH:MM:SS`. */
export function formatTime(value) {
  const total = Number(value);
  if (!Number.isInteger(total) || total < 0) return "--:--:--";
  const hour = Math.floor(total / 3600);
  const minute = Math.floor((total % 3600) / 60);
  const second = total % 60;
  const pad = (number) => String(number).padStart(2, "0");
  return `${pad(hour)}:${pad(minute)}:${pad(second)}`;
}

/** 시각(ISO 문자열 또는 ms)을 한국 시간 날짜 키 `YYYY.MM.DD` 로. */
export function kstDateKey(input) {
  const ms = typeof input === "number" ? input : Date.parse(String(input == null ? "" : input));
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + KST_OFFSET_MS).toISOString().slice(0, 10).replace(/-/g, ".");
}

/** 합방이 걸쳐 있는 한국 시간 날짜 범위(시작일~종료일). */
export function eventDateRange(event) {
  const startKey = kstDateKey(event && event.start);
  const endKey = kstDateKey(event && event.end);
  if (!startKey || !endKey) return null;
  return { startKey, endKey: endKey < startKey ? startKey : endKey };
}

/** 자정을 넘긴 합방도 시작일과 종료일 양쪽에서 찾을 수 있습니다. */
export function eventCoversDate(event, dateKey) {
  const range = eventDateRange(event);
  if (!range) return false;
  return dateKey >= range.startKey && dateKey <= range.endKey;
}

/** 그 날짜에 걸친 합방 목록 — 같은 eventId 는 한 번만, 시작 시각 순. */
export function findEventsOnDate(events, dateKey) {
  const seen = new Set();
  const out = [];
  for (const event of events || []) {
    if (!event || !event.eventId || seen.has(event.eventId)) continue;
    if (!eventCoversDate(event, dateKey)) continue;
    seen.add(event.eventId);
    out.push(event);
  }
  return out.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

export function findView(event, memberId) {
  const id = String(memberId == null ? "" : memberId).trim().toLowerCase();
  if (!id) return null;
  return ((event && event.views) || []).find((view) => view && String(view.member || "").toLowerCase() === id) || null;
}

export function participantIds(event) {
  const out = [];
  for (const view of (event && event.views) || []) {
    const id = String((view && view.member) || "").trim().toLowerCase();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** 그 날짜에 걸쳤고 그 멤버가 참여한 합방 — 같은 ID 는 한 번만. */
export function findEventsForMemberOnDate(events, dateKey, memberId) {
  return findEventsOnDate(events, dateKey).filter((event) => Boolean(findView(event, memberId)));
}

function normalizePart(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : 1;
}

export function normalizeStatus(value) {
  const text = String(value == null ? "" : value).trim().toLowerCase();
  if (text === "verified" || text === "estimated" || text === "pending") return text;
  return "pending";
}

export function statusLabel(status) {
  return STATUS_LABELS[normalizeStatus(status)] || STATUS_LABELS.pending;
}

/**
 * 멤버별 다시보기 구간 목록. `segments` 가 있으면 회차(part)별로 나누고,
 * 없으면 영상 하나를 1회차로 봅니다.
 * 공개 여부(published)는 true 일 때만 공개, 검수 상태(status)는 없으면 보정 대기입니다.
 */
export function partsOf(view) {
  if (!view) return [];
  const list = Array.isArray(view.segments) && view.segments.length ? view.segments : [view];
  return list.map((segment, index) => {
    const source = segment || {};
    const rawPart = source.part != null ? source.part : source.segment != null ? source.segment : index + 1;
    return {
      part: normalizePart(rawPart),
      videoId: source.videoId != null ? String(source.videoId) : "",
      anchor: Number.isInteger(source.anchor) ? source.anchor : null,
      duration: Number.isInteger(source.duration) ? source.duration : null,
      published: source.published === true,
      deleted: source.deleted === true,
      status: normalizeStatus(source.status),
    };
  });
}

/** 등록된 공개 영상 ID 로만 치지직 링크를 만듭니다. */
export function buildChzzkLink(videoId, sec) {
  const id = String(videoId == null ? "" : videoId).trim();
  if (!/^\d{1,20}$/.test(id)) return null;
  if (!Number.isInteger(sec) || sec < 0) return null;
  return `${CHZZK_VIDEO_BASE}${id}?currentTime=${sec}`;
}

/**
 * 같은 장면을 대상 멤버의 시점으로 옮깁니다.
 * 같은 회차(part) 안에서만 계산하고, 범위를 벗어나면 targetSec 은 null 에 reason `out_of_range`.
 * 링크는 공개(published) + 삭제 아님 + 검수 완료(verified) 또는 예상 시점(estimated)일 때 만듭니다.
 * (보정 대기 pending·비공개·삭제된 영상은 링크를 만들지 않습니다.)
 */
export function computeShift({ event, sourceMember, sourceSec, targetMember, part: wantedPart = null }) {
  const base = {
    sourceMember,
    targetMember,
    sourceSec: Number.isInteger(sourceSec) ? sourceSec : null,
    sourceTime: Number.isInteger(sourceSec) ? formatTime(sourceSec) : "--:--:--",
    targetSec: null,
    targetTime: null,
    status: null,
    statusLabel: null,
    link: null,
    ok: false,
    reason: null,
    part: null,
  };
  if (!Number.isInteger(sourceSec) || sourceSec < 0) return { ...base, reason: "out_of_range" };

  const sourceView = findView(event, sourceMember);
  if (!sourceView) return { ...base, reason: "not_participant" };
  const sourceParts = partsOf(sourceView);
  let sourcePart = wantedPart != null ? sourceParts.find((candidate) => candidate.part === wantedPart) : null;
  if (!sourcePart) {
    sourcePart = sourceParts.find((candidate) => candidate.duration != null && sourceSec >= 0 && sourceSec < candidate.duration);
  }
  if (!sourcePart || sourcePart.duration == null || sourceSec < 0 || sourceSec >= sourcePart.duration) {
    return { ...base, reason: "out_of_range" };
  }
  const part = sourcePart.part;
  const scoped = { ...base, part };

  if (sourcePart.anchor == null) {
    return { ...scoped, status: "pending", statusLabel: STATUS_LABELS.pending, reason: "pending" };
  }

  const targetView = findView(event, targetMember);
  if (!targetView) return { ...scoped, reason: "not_participant" };
  const targetPart = partsOf(targetView).find((candidate) => candidate.part === part);
  if (!targetPart) return { ...scoped, reason: "missing_segment" };

  const status = normalizeStatus(targetPart.status);
  if (targetPart.anchor == null) {
    return { ...scoped, status: "pending", statusLabel: STATUS_LABELS.pending, reason: "pending" };
  }

  const targetSec = targetPart.anchor + (sourceSec - sourcePart.anchor);
  if (!Number.isInteger(targetSec) || targetPart.duration == null || targetSec < 0 || targetSec >= targetPart.duration) {
    return { ...scoped, status, statusLabel: statusLabel(status), reason: "out_of_range" };
  }

  const computed = {
    ...scoped,
    targetSec,
    targetTime: formatTime(targetSec),
    status,
    statusLabel: statusLabel(status),
    ok: true,
  };
  if (targetPart.deleted) return { ...computed, reason: "deleted" };
  if (!targetPart.published) return { ...computed, reason: "private" };
  if (status === "pending") return { ...computed, reason: "pending" };

  const link = buildChzzkLink(targetPart.videoId, targetSec);
  if (!link) return { ...computed, reason: "no_video" };
  // 예상 시점(estimated)도 링크를 만들되, 화면에서 "(예상)"·안내 문구로 구분합니다.
  return { ...computed, link };
}

/** 대상별로 한 번에 계산 — `전체 보기` 와 공유 메시지에 씁니다. */
export function computeAllTargets({ event, sourceMember, sourceSec, part = null }) {
  return participantIds(event)
    .filter((memberId) => memberId !== String(sourceMember || "").toLowerCase())
    .map((memberId) => computeShift({ event, sourceMember, sourceSec, targetMember: memberId, part }));
}

/** `10초 전` — 기준 시점을 10초 앞으로 옮긴 초. 0 미만이면 null. */
export function shiftBack(sourceSec, seconds = 10) {
  if (!Number.isInteger(sourceSec)) return null;
  const next = sourceSec - Math.abs(seconds);
  return next < 0 ? null : next;
}
