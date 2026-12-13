// 치지직 공개 경로만 쓴다.
//
//   GET https://api.chzzk.naver.com/polling/v2/channels/{channelId}/live-status
//       -> content.status "OPEN"|"CLOSE", liveTitle, chatChannelId, openDate, concurrentUserCount, liveId
//   GET https://api.chzzk.naver.com/service/v1/channels/{channelId}/videos?size=20&sortType=LATEST
//       -> content.data[] 에 videoNo·videoTitle·videoType·publishDate·duration·thumbnailImageUrl
//   GET https://comm-api.game.naver.com/nng_main/v1/chats/access-token?channelId=…&chatType=STREAMING
//       -> content.accessToken  (채팅 웹소켓 인증용, 로그인 불필요)
//
// 다시보기 시점 주소는 치지직이 자기 클립의 "원본 영상" 링크에 쓰는 형식 그대로다.
//   https://chzzk.naver.com/video/{videoNo}?currentTime={초}

import { parseKst } from "./util.js";

export const CHZZK_API = "https://api.chzzk.naver.com";
export const CHAT_TOKEN_API = "https://comm-api.game.naver.com/nng_main/v1/chats/access-token";
export const VIDEO_URL = "https://chzzk.naver.com/video/";
export const FETCH_TIMEOUT_MS = 15000;

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/** 다시보기 시점 주소. 초는 0 이상 정수. */
export function videoUrl(videoNo, seconds = 0) {
  const no = String(videoNo == null ? "" : videoNo).replace(/\D/g, "");
  const sec = Math.max(0, Math.floor(Number(seconds) || 0));
  if (!no) return "";
  return `${VIDEO_URL}${no}?currentTime=${sec}`;
}

function initOf(timeoutMs = FETCH_TIMEOUT_MS) {
  const init = { headers: { "user-agent": UA, accept: "application/json" } };
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    try {
      init.signal = AbortSignal.timeout(timeoutMs);
    } catch (e) {
      // 신호를 못 걸어도 요청은 그대로 보낸다.
    }
  }
  return init;
}

async function getJson(url, { fetchImpl = fetch, timeoutMs } = {}) {
  const res = await fetchImpl(url, initOf(timeoutMs));
  if (!res || !res.ok) throw new Error(`치지직 응답 ${res ? res.status : "없음"}`);
  const json = await res.json();
  if (!json || Number(json.code) !== 200) throw new Error(`치지직 오류 ${json ? json.code : "?"}`);
  return json;
}

/** live-status 응답 -> 방송 상태. */
export function parseLiveStatus(json) {
  const c = (json && json.content) || null;
  const out = {
    status: "",
    title: "",
    chatChannelId: "",
    liveId: "",
    openAt: 0,
    viewers: 0,
    category: "",
  };
  if (!c || typeof c !== "object") return out;
  out.status = String(c.status || "").toUpperCase();
  out.title = String(c.liveTitle || "").trim();
  out.chatChannelId = String(c.chatChannelId || "");
  out.liveId = String(c.liveId == null ? "" : c.liveId);
  out.openAt = parseKst(c.openDate);
  out.viewers = Number(c.concurrentUserCount) || 0;
  out.category = String(c.liveCategoryValue || "").trim();
  return out;
}

/** 채널 하나의 지금 방송 상태. */
export async function fetchLiveStatus(channelId, deps = {}) {
  const url = `${CHZZK_API}/polling/v2/channels/${channelId}/live-status`;
  return parseLiveStatus(await getJson(url, deps));
}

/** 채팅 읽기 토큰. 못 받으면 null. */
export async function fetchChatAccessToken(chatChannelId, deps = {}) {
  const url = `${CHAT_TOKEN_API}?channelId=${encodeURIComponent(chatChannelId)}&chatType=STREAMING`;
  try {
    const json = await getJson(url, deps);
    const content = (json && json.content) || {};
    if (!content.accessToken) return null;
    return {
      accessToken: String(content.accessToken),
      extraToken: String(content.extraToken || ""),
    };
  } catch (e) {
    return null;
  }
}

/** 다시보기 목록. videoType "REPLAY" 만 남긴다. */
export function parseVideos(json) {
  const content = (json && json.content) || {};
  const list = Array.isArray(content.data) ? content.data : [];
  const out = [];
  for (const item of list) {
    if (!item || item.videoNo == null) continue;
    if (item.videoType && item.videoType !== "REPLAY") continue;
    const videoNo = Number(item.videoNo);
    if (!Number.isFinite(videoNo)) continue;
    out.push({
      videoNo,
      title: String(item.videoTitle || "").trim(),
      duration: Math.max(0, Number(item.duration) || 0),
      publishedAt: parseKst(item.publishDate),
      publishDate: String(item.publishDate || ""),
      thumbnail: String(item.thumbnailImageUrl || ""),
      url: VIDEO_URL + videoNo,
    });
  }
  out.sort((a, b) => b.videoNo - a.videoNo);
  return out;
}

/** 채널의 최근 다시보기(최신순). */
export async function fetchChannelVideos(channelId, { size = 20, fetchImpl = fetch, timeoutMs } = {}) {
  const n = Math.min(30, Math.max(1, Number(size) || 20));
  const url = `${CHZZK_API}/service/v1/channels/${channelId}/videos?size=${n}&sortType=LATEST`;
  return parseVideos(await getJson(url, { fetchImpl, timeoutMs }));
}
