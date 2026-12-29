import test from "node:test";
import assert from "node:assert/strict";
import { classifyClip, scoreClip } from "../src/classifyClip.js";
import { CLIP_TAG_BADGES, clipTagBadge, clipTagOf } from "../src/tagBadge.js";

// 제목, 기대 주 태그, 순서가 있는 기대 보조 태그, 판정 근거
const cases = [
  ["노래하다가 터진 방송사고", "사고/레전드", ["노래"], "사건 12점, 노래 9점"],
  ["노래방 위치 알려 줘", "기타", [], "장소만 언급"],
  ["코인 노래방에서 있었던 썰", "토크", [], "장소 제외 후 썰"],
  ["노래방에서 노래하는 중", "노래", [], "별도의 가창 표현"],
  ["노래방에서 부른 첫 곡", "노래", [], "장소 뒤 가창 동사"],
  ["노래 안 해요 오늘은 저챗", "토크", [], "노래 부정"],
  ["커버 장착 완료", "기타", [], "커버 단독 제외"],
  ["듀엣 커버곡", "합방", ["노래"], "두 범주 6점 동점"],
  ["게임 끝", "기타", [], "종료 표현만 있음"],
  ["게임 끝나고 잡담", "토크", [], "종료 뒤 활동"],
  ["게임 끝! 발로란트 5킬 다시보기", "게임", [], "별도의 게임명과 킬 수"],
  ["리그 오브 레전드 한타", "게임", [], "게임명 속 레전드 제외"],
  ["롤케이크 먹으면서 수다", "토크", [], "롤 부분 일치 제외"],
  ["발로 차 버린 공", "기타", [], "발로 동음이의어"],
  ["ＶＡＬＯＲＡＮＴ_합방", "합방", ["게임"], "전각 영문과 구분자 정규화"],
  ["합방 취소 후 혼자 마인크래프트", "게임", [], "취소된 합방 제외"],
  ["종합방송 채널 안내", "기타", [], "종합방송 안의 합방 제외"],
  ["같이 보자 ㅋㅋㅋㅋ", "기타", [], "같이 2점만 인정"],
  ["이거 사고 싶다", "기타", [], "사고 단독 제외"],
  ["방송사고 아님! Q&A", "토크", [], "사건 부정과 영문 질의응답"],
  ["역대급 레전드 저챗", "사고/레전드", ["토크"], "사건 8점, 토크 7점"],
  ["합방 중 노래하다 방송사고 난 게임", "사고/레전드", ["노래", "합방"], "네 후보 중 상위 세 개"],
  ["마인크래프트 저챗", "게임", ["토크"], "7점 동점에서 게임 우선"],
  ["같이 같이 같이 ㅋㅋ", "기타", [], "같은 행 반복 가산 금지"],
  ["  🎧  ㅋㅋㅋ  ", "기타", [], "유효한 단서 없음"],
];

for (const [title, primaryTag, secondaryTags] of cases) {
  test(`classifyClip: ${title}`, () => {
    assert.deepEqual(classifyClip(title), { primaryTag, secondaryTags }, JSON.stringify(scoreClip(title)));
  });
}

test("classifyClip: 빈 제목은 기타, 문자열이 아닌 입력은 TypeError", () => {
  assert.deepEqual(classifyClip("   "), { primaryTag: "기타", secondaryTags: [] });
  assert.throws(() => classifyClip(123), TypeError);
});

test("clipTagBadge: 주 태그 배지, 기타·빈 값은 붙이지 않는다", () => {
  assert.equal(clipTagBadge("마인크래프트 저챗"), "🎮 게임");
  assert.equal(clipTagBadge("노래방에서 신곡 부르기"), "🎵 노래");
  assert.equal(clipTagBadge("듀엣 커버곡"), "🤝 합방");
  assert.equal(clipTagBadge("역대급 레전드 저챗"), "💥 사고/레전드");
  assert.equal(clipTagBadge("오늘은 잡담"), "💬 토크");
  assert.equal(clipTagBadge("테스트 방송"), "");
  assert.equal(clipTagBadge(""), "");
  assert.equal(clipTagBadge(null), "");
  assert.equal(clipTagOf(123), "기타");
  assert.equal(CLIP_TAG_BADGES["기타"], undefined);
});
