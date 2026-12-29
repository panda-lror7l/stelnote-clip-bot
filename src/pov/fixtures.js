// /다른시점 자동 테스트·미리보기용 가상 합방 예시입니다. 실제 방송 기록이 아닙니다.
// `POV_FIXTURE=1` 일 때만 읽고, 운영 환경에서는 절대 켜지 마세요.
// 예시 videoId(101, 102 …)는 테스트 전용이라 실제 합방 목록(src/data/pov-events.js)에는 넣지 않습니다.

export default [
  {
    eventId: "demo-1225",
    title: "테스트 합방",
    start: "2026-12-25T20:15:00+09:00",
    end: "2026-12-25T22:30:00+09:00",
    views: [
      { member: "tabi", videoId: "101", anchor: 1800, duration: 9000, published: true, status: "verified" },
      { member: "lize", videoId: "102", anchor: 900, duration: 8100, published: true, status: "verified" },
    ],
    scenes: [{ title: "게임 시작", delta: 0 }],
    fixture: true,
  },
  {
    eventId: "demo-1220-a",
    title: "테스트 합방 A",
    start: "2026-12-20T19:00:00+09:00",
    end: "2026-12-20T21:00:00+09:00",
    views: [
      { member: "tabi", videoId: "111", anchor: 600, duration: 7200, published: true, status: "verified" },
      { member: "lize", videoId: "112", anchor: 300, duration: 7200, published: true, status: "verified" },
    ],
    scenes: [{ title: "인사", delta: 0 }],
    fixture: true,
  },
  {
    eventId: "demo-1220-b",
    title: "테스트 합방 B",
    start: "2026-12-20T21:30:00+09:00",
    end: "2026-12-20T23:30:00+09:00",
    views: [
      { member: "tabi", videoId: "121", anchor: 120, duration: 7200, published: true, status: "verified" },
      { member: "hina", videoId: "122", anchor: 240, duration: 7200, published: true, status: "verified" },
    ],
    scenes: [{ title: "게임 시작", delta: 0 }],
    fixture: true,
  },
  {
    eventId: "demo-midnight",
    title: "자정 넘긴 테스트 합방",
    start: "2026-12-28T23:00:00+09:00",
    end: "2026-12-29T02:00:00+09:00",
    views: [
      { member: "tabi", videoId: "131", anchor: 600, duration: 10800, published: true, status: "verified" },
      { member: "lize", videoId: "132", anchor: 300, duration: 10800, published: true, status: "verified" },
    ],
    scenes: [{ title: "시작", delta: 0 }],
    fixture: true,
  },
  {
    eventId: "demo-boundary",
    title: "경계 테스트 합방",
    start: "2026-12-26T20:00:00+09:00",
    end: "2026-12-26T22:00:00+09:00",
    views: [
      { member: "tabi", videoId: "301", anchor: 1800, duration: 3600, published: true, status: "verified" },
      { member: "lize", videoId: "302", anchor: 900, duration: 1000, published: true, status: "verified" },
    ],
    scenes: [{ title: "게임 시작", delta: 0 }],
    fixture: true,
  },
  {
    eventId: "demo-exceptions",
    title: "예외 화면 테스트 합방",
    start: "2026-12-24T20:00:00+09:00",
    end: "2026-12-24T23:00:00+09:00",
    views: [
      { member: "tabi", videoId: "401", anchor: 600, duration: 3600, published: true, status: "verified" },
      { member: "lize", videoId: "411", anchor: 300, duration: 3600, published: true, status: "verified" },
      { member: "hina", videoId: "421", anchor: 400, duration: 3600, published: true, status: "verified", deleted: true },
      { member: "mashiro", videoId: "431", anchor: 500, duration: 3600, published: false, status: "verified" },
      { member: "nana", videoId: "441", anchor: 500, duration: 3600, published: true, status: "estimated" },
      { member: "rin", videoId: "451", anchor: null, duration: 3600, published: true, status: "pending" },
    ],
    scenes: [{ title: "게임 시작", delta: 0 }],
    fixture: true,
  },
  {
    eventId: "demo-edge",
    title: "예외 테스트 합방",
    start: "2026-12-27T20:00:00+09:00",
    end: "2026-12-27T23:00:00+09:00",
    views: [
      {
        member: "tabi",
        segments: [
          { part: 1, videoId: "201", anchor: 600, duration: 1800, published: true, status: "verified" },
          { part: 2, videoId: "202", anchor: 300, duration: 1800, published: true, status: "verified" },
        ],
      },
      { member: "lize", segments: [{ part: 1, videoId: "211", anchor: 300, duration: 1800, published: true, status: "verified" }] },
      { member: "riko", videoId: "261", anchor: 300, duration: 1800, published: true, status: "verified" },
      { member: "hina", videoId: "221", anchor: 400, duration: 3600, published: true, status: "verified", deleted: true },
      { member: "mashiro", videoId: "231", anchor: 500, duration: 3600, published: false, status: "verified" },
      { member: "nana", videoId: "241", anchor: 500, duration: 3600, published: true, status: "estimated" },
      { member: "rin", videoId: "251", anchor: null, duration: 3600, published: true, status: "pending" },
    ],
    scenes: [{ title: "게임 시작", delta: 0 }],
    fixture: true,
  },
];
