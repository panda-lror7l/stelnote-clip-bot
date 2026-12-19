// 2026-12-20 스텔라이브 크리스마스 온라인 콘서트 《STELLIVE : OUR LITTLE CHRISTMAS》
// 콘서트 당일 하루 동안 스텔라이브 공식 치지직 채널도 화력 감지·세션 수집 대상에 넣습니다.
//   · 공식 공지: https://stellive.me/news/17270
//   · 공식 채널: STELLIVEOFFICIAL (검증 표시) — https://chzzk.naver.com/19756e03390de6b00dad0db88e0bb058

export const OFFICIAL_CHANNEL_ID = "19756e03390de6b00dad0db88e0bb058";
export const OFFICIAL_CHANNEL_URL = `https://chzzk.naver.com/${OFFICIAL_CHANNEL_ID}`;
export const OFFICIAL_LIVE_URL = `https://chzzk.naver.com/live/${OFFICIAL_CHANNEL_ID}`;
export const CONCERT_DATE = "2026-12-20";
export const CONCERT_TITLE = "STELLIVE : OUR LITTLE CHRISTMAS";
export const CONCERT_START_ISO = "2026-12-20T19:00:00+09:00";
export const CONCERT_WINDOW_START_MS = Date.parse("2026-12-20T00:00:00+09:00");
// 자정을 넘겨 끝나는 방종까지 챙기도록 다음 날 오전 4시까지 감시합니다.
export const CONCERT_WINDOW_END_MS = Date.parse("2026-12-21T04:00:00+09:00");

export const OFFICIAL_MEMBER = {
  id: "official",
  name: "스텔라이브 공식",
  color: "#c0392b",
  channelId: OFFICIAL_CHANNEL_ID,
  emoji: "🎄",
  concert: true,
};

/** 콘서트 감시 시간대인지(2026-12-20 00:00 ~ 12-21 04:00 KST). */
export function inConcertWindow(now = Date.now()) {
  const t = Number(now);
  return Number.isFinite(t) && t >= CONCERT_WINDOW_START_MS && t < CONCERT_WINDOW_END_MS;
}
