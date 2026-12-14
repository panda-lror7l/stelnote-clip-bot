// 서버별 알림 방식. 한 곳에서만 정해 두고 저장소·명령·발송이 같이 본다.
//
//   instant              방종 뒤 다시보기가 붙으면 TOP 5
//   morning              다음 날 아침에 어제 방송 요약
//   both                 방종 직후 + 아침
//   realtime             생방 중 채팅이 터질 때 바로
//   realtime_and_instant 실시간 + 방종 뒤 다시보기 요약

export const MODES = ["instant", "morning", "both", "realtime", "realtime_and_instant"];

export const MODE_DEFAULT = "realtime_and_instant";

export const MODE_LABEL = {
  instant: "방종 직후",
  morning: "아침 요약",
  both: "방종 직후 + 아침",
  realtime: "실시간 (생방 중)",
  realtime_and_instant: "실시간 + 방종 요약",
};

export const MODE_CHOICES = [
  { name: MODE_LABEL.realtime_and_instant, value: "realtime_and_instant" },
  { name: MODE_LABEL.realtime, value: "realtime" },
  { name: MODE_LABEL.instant, value: "instant" },
  { name: MODE_LABEL.both, value: "both" },
  { name: MODE_LABEL.morning, value: "morning" },
];

/** 모르는 값은 기본값으로. */
export function normalizeMode(mode) {
  return MODES.includes(mode) ? mode : MODE_DEFAULT;
}

/** 방종 뒤 다시보기 하이라이트를 보내는 방식인가. */
export function modeSendsSession(mode) {
  return mode === "instant" || mode === "both" || mode === "realtime_and_instant";
}

/** 아침 요약을 보내는 방식인가. */
export function modeSendsDigest(mode) {
  return mode === "morning" || mode === "both";
}

/** 생방 중 실시간 알림을 보내는 방식인가. */
export function modeSendsRealtime(mode) {
  return mode === "realtime" || mode === "realtime_and_instant";
}
