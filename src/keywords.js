// 인기 단어 — 최근 채팅(10~20초 버퍼)에서 가장 많이 보인 낱말 최대 3개.
// 채팅 원문은 저장하지 않고, 숫자를 셀 때만 이 함수로 훑는다.
//
//   · 한글·영문·숫자 낱말만 본다(URL·이모지·문장부호는 버린다).
//   · ㅋㅋ·ㅎㅎ·ㅠㅠ·ㅇㅇ 처럼 자음/모음만 있는 소리와 한 글자 낱말은 뺀다.
//   · 조사(은/는/이/가/을/를/에/의/로/와/과/도/만 …)는 끝에서 떼어 낸다.
//   · 흔한 군더더기(진짜·그냥·뭐해 …)는 불용어로 뺀다.

export const KEYWORD_LIMIT = 3;
export const KEYWORD_MAX_LEN = 20;
export const KEYWORD_WINDOW_MS = 20 * 1000;

const JAMO_ONLY = /^[\u3131-\u318E]+$/;
const PARTICLE_TAIL =
  /(으로|에서|에게|한테|까지|부터|처럼|보다|같이|하고|이랑|은|는|이|가|을|를|에|의|로|와|과|도|만|랑|야|아|요)$/;
const WORD_RE = /[\p{L}\p{N}]+/gu;

export const STOPWORDS = new Set([
  "진짜", "정말", "너무", "그냥", "근데", "그리고", "그래서", "그럼", "그러면",
  "이거", "저거", "그거", "여기", "거기", "저기", "이건", "그건", "저건",
  "뭐", "뭐야", "뭐해", "뭐지", "왜", "누구", "언제", "어디", "어떻게", "몇",
  "아니", "아니야", "아닌데", "아니요", "맞아", "맞아요", "맞음", "맞다",
  "있어", "있어요", "있음", "없어", "없어요", "없음", "해요", "해줘", "하자", "한다",
  "같아", "같아요", "같은", "보여", "보여요", "좋아", "좋아요", "좋다",
  "감사", "감사합니다", "고마워", "고마워요", "안녕", "안녕하세요", "하이",
  "네", "예", "응", "어", "음", "아", "아아", "오", "와", "와아", "헐",
  "잠깐", "지금", "오늘", "내일", "어제", "방금", "다시", "한번", "이제", "아직", "이미",
  "사랑", "사랑해", "사랑해요", "축하", "축하해", "수고", "수고했어",
  "the", "and", "you", "for", "that", "this", "with", "have", "lol", "ok", "okay",
  "yes", "no", "hi", "hello", "ww", "kk", "lmao",
]);

/** 낱말 끝의 조사를 뗀다. 두 글자 미만이 되면 떼지 않는다. */
export function stripParticle(word) {
  const raw = String(word || "");
  if (raw.length < 3) return raw;
  const match = raw.match(PARTICLE_TAIL);
  if (!match) return raw;
  const stem = raw.slice(0, raw.length - match[0].length);
  return stem.length >= 2 ? stem : raw;
}

/** 한 낱말이 쓸 만한 키워드인가. */
export function isKeywordCandidate(word) {
  if (!word) return false;
  if (word.length < 2 || word.length > KEYWORD_MAX_LEN) return false;
  if (JAMO_ONLY.test(word)) return false;
  if (/^\d+$/.test(word)) return false;
  if (STOPWORDS.has(word.toLowerCase())) return false;
  return true;
}

/**
 * 채팅 문장들에서 인기 단어를 센다.
 * @param {Array<string|{text?:string, msg?:string}>} texts
 * @param {{limit?:number}} options
 * @returns {string[]} 많이 나온 순(같으면 먼저 나온 순), 최대 limit 개
 */
export function extractKeywords(texts, { limit = KEYWORD_LIMIT } = {}) {
  const max = Math.max(1, Number(limit) || KEYWORD_LIMIT);
  const list = Array.isArray(texts) ? texts : [];
  const counts = new Map();
  let order = 0;
  for (const item of list) {
    const text = typeof item === "string" ? item : String((item && (item.text != null ? item.text : item.msg)) || "");
    if (!text) continue;
    // URL 은 낱말로 세지 않는다.
    const cleaned = text.replace(/https?:\/\/\S+|www\.\S+/gi, " ");
    for (const raw of cleaned.match(WORD_RE) || []) {
      const word = stripParticle(raw).toLowerCase();
      if (!isKeywordCandidate(word)) continue;
      const row = counts.get(word);
      if (row) row.count += 1;
      else counts.set(word, { count: 1, first: order });
      order += 1;
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[1].first - b[1].first)
    .slice(0, max)
    .map(([word]) => word);
}

/** 피크·이벤트에 실려 다니는 keywords 배열을 깔끔하게 — 문자열 최대 limit 개. */
export function cleanKeywords(list, { limit = KEYWORD_LIMIT } = {}) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const word = String(item == null ? "" : item).trim();
    if (!word || out.includes(word)) continue;
    out.push(word);
    if (out.length >= limit) break;
  }
  return out;
}

/** 버퍼에서 오래된 문장을 걷어낸다 — 최근 windowMs 안의 것만 남긴다. */
export function pruneTexts(texts, now = Date.now(), { windowMs = KEYWORD_WINDOW_MS } = {}) {
  if (!Array.isArray(texts)) return [];
  const from = Number(now) - Math.max(0, Number(windowMs) || 0);
  return texts.filter((row) => row && Number(row.at) >= from);
}
