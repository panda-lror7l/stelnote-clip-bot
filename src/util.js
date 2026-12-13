// 시간·문자열 잔손질. 화면과 디스코드에 그대로 나가는 값만 다룬다.

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

const pad2 = (n) => String(n).padStart(2, "0");

/** KST 기준 "2026-12-14". */
export function kstDate(ms) {
  const d = new Date(Number(ms) + KST_OFFSET_MS);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** KST 기준 "12.14 21:03". */
export function kstStamp(ms) {
  const d = new Date(Number(ms) + KST_OFFSET_MS);
  if (Number.isNaN(d.getTime())) return "-";
  return `${pad2(d.getUTCMonth() + 1)}.${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

/** KST 기준 "2026-12-14 21:03". */
export function kstDateTime(ms) {
  const d = new Date(Number(ms) + KST_OFFSET_MS);
  if (Number.isNaN(d.getTime())) return "-";
  return `${kstDate(ms)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

/** KST 기준 시(0~23). */
export function kstHour(ms) {
  return new Date(Number(ms) + KST_OFFSET_MS).getUTCHours();
}

/** 경과 초 -> "01:23:45" (한 시간이 안 되면 "23:45"). */
export function stamp(seconds, { hours = true } = {}) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0 || hours) return `${pad2(h)}:${pad2(m)}:${pad2(s)}`;
  return `${pad2(m)}:${pad2(s)}`;
}

/** "3시간 4분" / "48분" */
export function humanDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (!total) return "";
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h && m) return `${h}시간 ${m}분`;
  if (h) return `${h}시간`;
  if (m) return `${m}분`;
  return `${total}초`;
}

/** "2026-12-14 21:03:11" (KST) -> epoch ms. 못 읽으면 0. */
export function parseKst(text) {
  const m = String(text || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return 0;
  const ms = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || "00"}+09:00`);
  return Number.isFinite(ms) ? ms : 0;
}

/** 줄바꿈·중복 공백을 한 줄로. 디스코드 제목·오류 문구용. */
export function oneLine(value, max = 300) {
  const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

export function clampInt(value, min, max, fallback) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}
