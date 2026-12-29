// /다른시점 합방 목록 — 운영자가 검토해서 등록한 합방만 적습니다.
// 배열 안은 JSON 과 같은 형식이고, 비어 있으면 아직 등록된 합방이 없다는 뜻입니다.
// 예시 데이터는 src/pov/fixtures.js 에 따로 있습니다(운영에서는 읽지 않음).
//
// 한 합방에 필요한 항목
//   eventId        합방 고유 ID (겹치지 않게)
//   title          합방 제목
//   start, end     시작·종료 시각 (시간대 포함 ISO 8601, 예: 2026-12-25T20:15:00+09:00)
//   views          멤버별 다시보기 — member, videoId, anchor(초), duration(초), published, status
//                  분할 영상은 views[].segments 에 part·videoId·anchor·duration·published·status 배열로
//   scenes         (선택) 주요 장면 — title, delta(공통 기준점에서 몇 초 뒤인지)
//
// status: "verified"(보정 완료) | "estimated"(예상 시점) | "pending"(보정 대기)
// 링크는 published: true 이고 status: "verified" 인 영상에만 만들어집니다.

export default [];
