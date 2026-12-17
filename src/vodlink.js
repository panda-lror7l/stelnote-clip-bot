// 🎬 다시보기 시점 원클릭 버튼.
//
//   방송 중에는 다시보기가 아직 없어서 "그 순간"을 눌러 갈 수 없다. 그래서 실시간 알림을 보낼 때
//   그 메시지의 (채널·메시지 id·방송 시작 후 초)를 세션에 적어 두고, 방종 뒤 다시보기(videoNo)가
//   붙는 순간 그 메시지에 링크 버튼을 PATCH 로 달아 준다.
//
//     ① 실시간 알림 메시지   → [🎬 그 시점 바로 열기] (알림이 울린 그 초로)
//     ② 방종 요약 메시지     → [🎬 최고 화력 시점] (기존 [📋 타임라인 복사] 옆에)
//     ③ /하이라이트 보기     → 방송마다 대표 시점 링크 버튼(최대 5개씩 한 줄)
//
//   · 이미 있는 컴포넌트는 그대로 두고 버튼만 덧붙인다. 같은 주소 버튼이 이미 있으면 건드리지 않는다.
//   · 메시지가 지워졌거나(10008·404) 권한이 없으면(403·50001·50013) 조용히 건너뛴다 — 방송 기록은 남는다.
//   · 디스코드 한도: 한 줄에 버튼 5개, 한 메시지에 줄 5개, 버튼 이름 80자.

import { timelineButton } from "./timeline.js";
import { bestPeak, jumpUrl } from "./peaks.js";
import { oneLine } from "./util.js";

export const VOD_BUTTON_LABEL = "🎬 그 시점 바로 열기";
export const VOD_BEST_LABEL = "🎬 최고 화력 시점";

export const MAX_BUTTONS_PER_ROW = 5;
export const MAX_ROWS = 5;
export const LABEL_MAX = 80;

const URL_PATTERN = /^https?:\/\/[^\s]+$/i;

/** 디스코드 링크 버튼(type 2, style 5) 하나. 주소가 이상하면 null. */
export function linkButton(url, label = "") {
  const target = String(url == null ? "" : url).trim();
  if (!URL_PATTERN.test(target)) return null;
  const text = oneLine(label, LABEL_MAX) || "다시보기";
  return { type: 2, style: 5, label: text, url: target };
}

/** 컴포넌트 배열을 JSON 모양으로 — discord.js 객체가 와도 저장·비교할 수 있게. */
export function componentRows(components) {
  const out = [];
  for (const row of Array.isArray(components) ? components : []) {
    if (!row) continue;
    let plain = row;
    if (typeof row.toJSON === "function") {
      try {
        plain = row.toJSON();
      } catch (e) {
        plain = row;
      }
    }
    if (!plain || typeof plain !== "object") continue;
    let copy = null;
    try {
      copy = JSON.parse(JSON.stringify(plain));
    } catch (e) {
      copy = null;
    }
    if (!copy || Number(copy.type) !== 1 || !Array.isArray(copy.components)) continue;
    out.push(copy);
  }
  return out;
}

function hasUrl(rows, url) {
  for (const row of rows) {
    for (const item of row.components || []) {
      if (item && String(item.url || "") === url) return true;
    }
  }
  return false;
}

/**
 * 컴포넌트에 링크 버튼 하나를 덧붙인다(기존 것은 보존).
 * 버튼만 있는 줄에 자리가 있으면 그 줄 끝에(= [📋 타임라인 복사] 옆에) 붙이고, 없으면 새 줄을 만든다.
 * @returns {{components: Array, added: boolean}}
 */
export function addLinkButton(components, { url, label = "" } = {}) {
  const rows = componentRows(components);
  const button = linkButton(url, label);
  if (!button) return { components: rows, added: false };
  if (hasUrl(rows, button.url)) return { components: rows, added: false };

  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const items = rows[i].components || [];
    if (!items.length) continue;
    const onlyButtons = items.every((item) => item && Number(item.type) === 2);
    if (!onlyButtons || items.length >= MAX_BUTTONS_PER_ROW) continue;
    rows[i] = { ...rows[i], components: [...items, button] };
    return { components: rows, added: true };
  }
  if (rows.length >= MAX_ROWS) return { components: rows, added: false };
  return { components: [...rows, { type: 1, components: [button] }], added: true };
}

/** 링크 버튼 묶음을 줄당 5개씩 담는다. 주소가 이상한 항목·넘치는 줄은 버린다. */
export function packLinkRows(items, { perRow = MAX_BUTTONS_PER_ROW, maxRows = MAX_ROWS } = {}) {
  const rows = [];
  for (const item of Array.isArray(items) ? items : []) {
    const button = linkButton(item && item.url, item && item.label);
    if (!button) continue;
    const last = rows[rows.length - 1];
    if (!last || last.components.length >= perRow) {
      if (rows.length >= maxRows) break;
      rows.push({ type: 1, components: [] });
    }
    rows[rows.length - 1].components.push(button);
  }
  return rows;
}

/** 지워졌거나 권한이 없어 손댈 수 없는 메시지인지(그런 건 조용히 넘어간다). */
export function isGoneError(error) {
  const code = Number(error && error.code) || 0;
  const status = Number(error && (error.status || error.httpStatus)) || 0;
  if ([10008, 10003, 50001, 50013].includes(code)) return true;
  if (status === 403 || status === 404) return true;
  return /unknown message|missing access|missing permissions|cannot edit/i.test(
    String((error && error.message) || error || "")
  );
}

/** 채널 id 로 채널을 찾는다(캐시에 없으면 한 번 조회). */
export async function channelOf(client, channelId) {
  const id = String(channelId == null ? "" : channelId).replace(/\D/g, "");
  if (!client || !id) return null;
  try {
    const cache = client.channels && client.channels.cache;
    const cached = cache && typeof cache.get === "function" ? cache.get(id) : null;
    if (cached) return cached;
    if (client.channels && typeof client.channels.fetch === "function") {
      return await client.channels.fetch(id);
    }
  } catch (e) {
    return null;
  }
  return null;
}

/**
 * 메시지 하나에 링크 버튼을 단다.
 * @returns {Promise<"patched"|"already"|"gone"|"missing"|"failed">}
 */
export async function patchMessageLink({ channel, messageId, url, label = "", log = () => {} } = {}) {
  const id = String(messageId == null ? "" : messageId).replace(/\D/g, "");
  if (!channel || !id || !channel.messages || typeof channel.messages.fetch !== "function") return "missing";

  let message = null;
  try {
    message = await channel.messages.fetch(id);
  } catch (error) {
    if (isGoneError(error)) return "gone";
    log(`[clip] 🎬 메시지를 못 찾았어요 — ${error && error.message ? error.message : error}`);
    return "failed";
  }
  if (!message) return "gone";

  const { components, added } = addLinkButton(message.components, { url, label });
  if (!added) return "already";

  try {
    await message.edit({ components });
    return "patched";
  } catch (error) {
    if (isGoneError(error)) return "gone";
    log(`[clip] 🎬 버튼을 달지 못했어요 — ${error && error.message ? error.message : error}`);
    return "failed";
  }
}

/** 방종 요약 임베드 아래 줄 — [📋 타임라인 복사] + (다시보기가 있으면) [🎬 최고 화력 시점]. */
export function sessionButtonRow(session) {
  const buttons = [];
  const copy = timelineButton(session && session.id);
  if (copy) buttons.push(copy);
  const best = bestPeak(session);
  const link = linkButton(jumpUrl(session, best), VOD_BEST_LABEL);
  if (link) buttons.push(link);
  if (!buttons.length) return null;
  return { type: 1, components: buttons };
}

/**
 * 세션에 기록해 둔 메시지들(실시간 알림·방종 요약)에 다시보기 시점 버튼을 단다.
 * @returns {Promise<{patched:number, already:number, gone:number, failed:number, missing:number, total:number}>}
 */
export async function linkSessionMessages({ client, session, log = () => {} } = {}) {
  const result = { patched: 0, already: 0, gone: 0, failed: 0, missing: 0, total: 0 };
  if (!client || !session || !session.videoNo) return result;

  const tasks = [];
  // ① 생방 중 보낸 실시간 알림 — 알림이 울린 그 초로.
  for (const row of Array.isArray(session.realtimeMessages) ? session.realtimeMessages : []) {
    if (!row || !row.messageId) continue;
    tasks.push({
      channelId: row.channelId,
      messageId: row.messageId,
      url: jumpUrl(session, { offsetSec: row.offsetSec }),
      label: VOD_BUTTON_LABEL,
    });
  }
  // ② 방종 요약 — 가장 센 화력 시점으로.
  const best = bestPeak(session);
  for (const row of Object.values(session.summaryMessages && typeof session.summaryMessages === "object" ? session.summaryMessages : {})) {
    if (!row || !row.messageId) continue;
    tasks.push({
      channelId: row.channelId,
      messageId: row.messageId,
      url: jumpUrl(session, best),
      label: VOD_BEST_LABEL,
    });
  }
  result.total = tasks.length;
  if (!tasks.length) return result;

  for (const task of tasks) {
    if (!task.url) {
      result.missing += 1;
      continue;
    }
    const channel = await channelOf(client, task.channelId);
    if (!channel) {
      result.missing += 1;
      continue;
    }
    const outcome = await patchMessageLink({ channel, messageId: task.messageId, url: task.url, label: task.label, log });
    if (outcome in result) result[outcome] += 1;
    else result.failed += 1;
  }
  return result;
}

/** 손댈 수 없는 것(gone·missing)이 하나도 없었는지 — 이때만 "다 됐다"로 표시한다. */
export function linkFinished(result) {
  if (!result) return false;
  return !result.failed && !result.missing;
}
