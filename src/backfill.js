// 방송이 끝난 세션에 다시보기(videoNo)를 붙인다.
//
// 다시보기는 방송이 끝나고 몇 분 뒤에 올라온다. 그래서 5분마다 "끝났는데 아직 주소가 없는" 세션만
// 골라 그 채널의 최근 다시보기 목록과 맞춘다.
//   · 방송이 끝난 시각(endAt)과 다시보기가 올라온 시각(publishDate)이 가까운 것
//   · 제목이 비슷한 것
// 두 가지로 고르고, 이미 다른 세션이 가져간 영상은 건너뛴다.

import { fetchChannelVideos } from "./chzzk.js";

export const UPLOAD_GAP_MS = 5 * 60 * 1000;
export const MAX_AGE_HOURS = 72;
export const TIME_SLACK_MS = 15 * 60 * 1000;

/** 제목 비교용 — 공백·기호·대소문자를 걷어낸다. */
export function normalizeTitle(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[\s\[\](){}<>《》「」『』"'`~!@#%^&*_+=|\\/:;,.?-]/g, "")
    .slice(0, 80);
}

/** 글자 2개 묶음이 얼마나 겹치는지(0~1). */
export function similarity(a, b) {
  const left = normalizeTitle(a);
  const right = normalizeTitle(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.length < 2 || right.length < 2) return left === right ? 1 : 0;
  const grams = new Map();
  for (let i = 0; i < left.length - 1; i += 1) {
    const g = left.slice(i, i + 2);
    grams.set(g, (grams.get(g) || 0) + 1);
  }
  let hit = 0;
  for (let i = 0; i < right.length - 1; i += 1) {
    const g = right.slice(i, i + 2);
    const n = grams.get(g) || 0;
    if (n > 0) {
      hit += 1;
      grams.set(g, n - 1);
    }
  }
  return (2 * hit) / (left.length - 1 + right.length - 1);
}

/**
 * 세션 하나에 맞는 다시보기 한 건.
 * @param {object} session { endAt, title }
 * @param {Array} videos fetchChannelVideos 결과
 * @param {{used?: Set<number>}} options
 */
export function matchVideo(session, videos, { used = new Set() } = {}) {
  const endAt = Number(session && session.endAt);
  if (!Number.isFinite(endAt) || !endAt) return null;
  const pool = (Array.isArray(videos) ? videos : []).filter(
    (v) => v && v.videoNo && !used.has(Number(v.videoNo))
  );
  if (!pool.length) return null;

  const scored = pool
    .map((video) => {
      const published = Number(video.publishedAt) || 0;
      const delta = published ? published - endAt : Number.POSITIVE_INFINITY;
      const diff = published ? Math.abs(delta - UPLOAD_GAP_MS) : Number.POSITIVE_INFINITY;
      const titleScore = similarity(session.title, video.title);
      return { video, delta, diff, titleScore };
    })
    // 방송이 끝나기 전에 올라온 영상은 이 방송이 아니다.
    .filter((row) => !Number.isFinite(row.delta) || row.delta > -TIME_SLACK_MS)
    .sort((a, b) => a.diff - b.diff);

  if (!scored.length) return null;
  const closest = scored[0];
  const byTitle = scored
    .slice(0, 3)
    .sort((a, b) => b.titleScore - a.titleScore || a.diff - b.diff)[0];

  // 제목이 꽤 닮았으면 그걸, 아니면 시간이 가장 가까운 것을 쓴다(6시간 안일 때만).
  if (byTitle && byTitle.titleScore >= 0.5) return byTitle.video;
  if (Number.isFinite(closest.diff) && closest.diff <= 6 * 60 * 60 * 1000) return closest.video;
  return null;
}

/**
 * 끝난 세션들에 다시보기를 붙인다.
 * @returns {{checked:number, filled:Array<{session:object, video:object}>}}
 */
export async function runBackfill({
  store,
  log = () => {},
  fetchImpl = fetch,
  now = Date.now,
  limit = 5,
  maxAgeHours = MAX_AGE_HOURS,
} = {}) {
  const pending = store.pendingBackfill({ limit });
  if (!pending.length) return { checked: 0, filled: [] };

  const used = new Set(
    store
      .recent({ limit: 400 })
      .map((s) => Number(s.videoNo))
      .filter((n) => Number.isFinite(n) && n > 0)
  );
  const byChannel = new Map();
  const filled = [];

  for (const session of pending) {
    store.markTried(session.id);
    if (now() - Number(session.endAt) > maxAgeHours * 60 * 60 * 1000) continue;

    let videos = byChannel.get(session.channelId);
    if (videos === undefined) {
      try {
        videos = await fetchChannelVideos(session.channelId, { size: 20, fetchImpl });
      } catch (error) {
        videos = null;
        log(
          `[clip] ${session.memberName} 다시보기 목록을 못 봤어요 — ${
            error && error.message ? error.message : error
          }`
        );
      }
      byChannel.set(session.channelId, videos);
    }
    if (!videos) continue;

    const video = matchVideo(session, videos, { used });
    if (!video) continue;
    used.add(video.videoNo);
    const saved = store.setVideo(session.id, video.videoNo);
    filled.push({ session: saved, video });
    log(`[clip] ${session.memberName} 다시보기 연결 — ${video.videoNo} · ${video.title}`);
  }

  return { checked: pending.length, filled };
}
