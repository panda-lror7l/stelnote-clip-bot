// 방종 요약에 넣는 화력 흐름 한 줄 — ▁▂▃▄▅▆▇█ 8단계.
//
//   · 세션의 flow(1분 칸 채팅 수 · store.recordFlow 가 쌓는다)를 12~16칸으로 압축한다.
//   · 가장 센 칸을 █ 로 두고 나머지를 상대 높이로 고른다.
//   · 값이 없거나 모두 0이면 ▁ 로만 채운다.

export const SPARK_CHARS = "▁▂▃▄▅▆▇█";
export const SPARK_BINS = 14;

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 숫자 배열을 정해진 칸 수로 압축한다(칸마다 평균). */
export function compressBins(values, bins = SPARK_BINS) {
  const nums = (Array.isArray(values) ? values : []).map(toNumber);
  if (!nums.length) return [];
  const count = Math.max(1, Math.min(Math.max(1, Number(bins) || SPARK_BINS), nums.length));
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const start = Math.floor((i * nums.length) / count);
    const end = Math.max(start + 1, Math.floor(((i + 1) * nums.length) / count));
    let sum = 0;
    let n = 0;
    for (let j = start; j < end && j < nums.length; j += 1) {
      sum += nums[j];
      n += 1;
    }
    out.push(n ? sum / n : 0);
  }
  return out;
}

/**
 * 채팅 흐름 숫자 배열 -> 스파크라인 문자열.
 * @param {number[]} values
 * @param {{bins?:number}} options
 */
export function sparkline(values, { bins = SPARK_BINS } = {}) {
  const points = compressBins(values, bins);
  if (!points.length) return "";
  const peak = Math.max(...points, 0);
  if (peak <= 0) return "▁".repeat(points.length);
  return points
    .map((value) => {
      const level = Math.min(SPARK_CHARS.length - 1, Math.max(0, Math.round((value / peak) * (SPARK_CHARS.length - 1))));
      return SPARK_CHARS[level];
    })
    .join("");
}

/** 세션의 flow 로 스파크라인을 만든다. 흐름이 없으면 "". */
export function sessionSparkline(session, { bins = SPARK_BINS } = {}) {
  const flow = session && Array.isArray(session.flow) ? session.flow : [];
  if (!flow.length) return "";
  return sparkline(flow, { bins });
}
