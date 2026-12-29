// 동점이면 앞선 태그가 우선이다. 한 행은 한 번만 가산한다.
const RULES = [
  ["사고/레전드", [
    [10, /방송\s*사고|송출\s*사고|음향\s*사고|마이크\s*사고/u],
    [8, /대참사|대형\s*사고|역대급\s*실수|흑역사|마이크\s*(?:안\s*끄|켜진)|송출\s*(?:끊|터)/u],
    [6, /레전드|legendary\b|역대급\s*명장면/u],
    [2, /역대급|웃음\s*폭발|터진|터졌다/u],
  ]],
  ["합방", [
    [8, /(?<!종)합방|합동\s*방송|콜라보(?:레이션)?|(?<![a-z])collab(?:oration)?(?![a-z])/u],
    [6, /게스트\s*(?:등장|초대|출연)|듀엣|디스코드\s*합류/u],
    [2, /함께|같이|둘이서|(?:^|\s)w\./u],
    [2, (_, speakers) => speakers >= 1],
    [2, (_, speakers) => speakers >= 2],
  ]],
  ["노래", [
    [7, /노래\s*방(?:에서\s*(?:부른|부르|불렀|불러|부를)|\s*라이브|송)|노래\s*(?:하|해|했|한|할|를?\s*(?:부르|불러|불렀|부른|부를))|노래뱅|노래\s*라이브|열창|가창|불러\s*보았다|우타와꾸/u],
    [6, /듀엣|커버\s*(?:곡|송|무대)|(?:곡|노래|신곡)\s*커버|고음\s*(?:도전|폭발)|아카펠라|(?<![a-z])(?:singing|song cover)(?![a-z])/u],
    [6, isTrack],
    [4, /노래(?!기|\s*방)|노래\s*방(?!송|에서\s*(?:부른|부르|불렀|불러|부를)|\s*라이브)|신곡|자작곡|신청곡|애창곡/u],
    [2, /고음|음이탈|후렴|가사|음정/u],
  ]],
  ["게임", [
    [7, /발로란트|마인크래프트|오버워치|리그\s*오브\s*레전드|배틀그라운드|로스트아크|실버\s*팰리스|메이플\s*스토리|콜\s*오브\s*듀티|(?<![a-z])(?:valorant|minecraft|league of legends|call of duty|maplestory|silver palace)(?![a-z])/u],
    [6, /(?<![가-힣])(?:롤|마크|배그|옵치|발로)(?=$|[^\p{L}\p{N}]|에서|하다|하는|한판|중|랭크|입문)|(?<![가-힣])콜옵|(?<![가-힣])메이플(?!\s*스토리)|랭크\s*전|보스\s*(?:전|클리어)|펜타\s*킬|트리플\s*킬|[1-9]\d*\s*킬|한타|플레이\s*영상/u],
    [5, /게임|(?<![가-힣])겜(?:방|중|하|플레이)|공포\s*겜|(?<![a-z])gaming(?![a-z])|(?:스팀|\bsteam\b)\s*(?:(?:여름|겨울|봄|가을)\s*)?(?:덱|겜|세일|할인|신작|라이브러리)/u],
    [4, /파티(?:원|를|에서|도)?\s*(?:모집|강퇴|매칭|플레이|구함|구해|구합니다)|(?:레이드|던전)\s*파티/u],
    [2, /클러치|승리|패배|공략|랭크|친추|스탯/u],
    [2, /만렙|파티(?=$|[^\p{L}\p{N}]|원|초대|도|를)/u],
  ]],
  ["토크", [
    [7, /저스트\s*채팅|저챗|잡담|수다|토크(?!나이저|렌치)|라디오|고민\s*상담|질의응답|(?<![a-z])(?:just chatting|q\s*&\s*a)(?![a-z])/u],
    [5, /썰(?:을|풀|방|전|(?=$|[^\p{L}\p{N}]))|이야기|얘기|(?:사연|편지)를?\s*(?:읽|소개|낭독)|근황|인터뷰|소통\s*방송/u],
    [2, /티키타카|채팅창|질문|리액션/u],
  ]],
  ["방종/인사", [
    [8, /방종|방송\s*(?:종료|마무리)|끝\s*인사|마무리\s*인사/u],
    [5, /(?<![가-힣])잘\s*자(?:요|용|렴)?(?![가-힣])|굿\s*나잇|작별\s*인사/u],
    [2, /뽀뽀|윙크/u],
  ]],
  ["더빙/상황극", [
    [7, /더빙|상황\s*극|역할\s*극|성대\s*모사|목소리\s*연기/u],
  ]],
  ["이벤트/기념일", [
    [6, /크리스마스|\b(?:christmas|x-?mas)\b|생일|기념일|\d+\s*주년|새해\s*(?:복|인사)|신년\s*특집|팬\s*미팅/u],
  ]],
];

const MASKS = {
  "노래": [
    /노래\s*방송[은이도을]?\s*(?:취소|불발|안\s*[함해하])|노래[는를]?\s*(?:안\s*[함해하부불]|못\s*(?:부|불)|아님|없이)/gu,
    /(?:코인\s*)?노래\s*방(?:에서는|에서|에는|에|은|을|도)?\s*(?:(?:안|못)\s*[가감갔갈간부불함해하]|(?:가지|부르지)\s*않|취소|알바|기계|사장|위치|가격|요금|간판)/gu,
    /코인\s*노래\s*방(?!송|.{0,16}(?:부른|부르|불렀|불러|부를|열창|라이브))/gu,
  ],
  "게임": [
    /게임[은이]?\s*(?:끝(?!판왕)|종료|안\s*[함해하]|아님)|게임\s*(?:회사|개발자|산업)/gu,
    /롤\s*(?:케이크|러코스터|모델)|발로[는도]?\s*[차찼걷뛰]|마크\s*트웨인|메이플\s*(?:시럽|나무|라떼)/gu,
    /(?:생일|홈|연말|크리스마스|할로윈|결혼|수영장|댄스)\s*파티/gu,
  ],
  "합방": [/합방[은이도을]?\s*(?:아님|아니|취소|불발|없|안\s*[함해하]|끝)|합방송국/gu],
  "사고/레전드": [/리그\s*오브\s*레전드|(?:방송|송출|음향|마이크)\s*사고[는가]?\s*(?:아님|아니|없)|레전드\s*아님/gu],
  "토크": [/토크\s*쇼\s*취소|잡담\s*없이|토크\s*(?:렌치|나이저)/gu],
  "방종/인사": [/방종[은이]?\s*(?:아님|취소|안\s*[함해하])|자유와\s*방종/gu],
  "더빙/상황극": [/(?:더빙|상황\s*극|역할\s*극)[은이]?\s*(?:아님|없이|취소)/gu],
};

function normalizeTitle(title) {
  if (typeof title !== "string") throw new TypeError("title은 문자열이어야 합니다.");
  return title.normalize("NFKC").toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/gu, "")
    .replace(/[_\s]+/gu, " ").trim();
}

const TRACK_NOTE = /\s+(?:하이라이트|소장용|풀버전|연습|반응|리액션)(?=\s|$).*/u;
const TRACK_SECTION = /\s*\((?:1절|2절|하이라이트|소장용|풀버전|연습|반응|리액션)\)/gu;

function isTrack(text) {
  // 날짜와 X 부가 정보, 앞쪽 장식 기호를 제외하고 한 쌍의 가수명과 곡명만 받는다.
  const line = text.replace(/(?:^|\s)(?:[@#]|https?:\/\/)\S+/gu, " ").trim()
    .replace(/^\[?\d{2,4}[./-]\d{1,2}[./-]\d{1,2}\.?\]?\s*/u, " ")
    .replace(/\s+/gu, " ").trim();
  const parts = line.split(/ [-–—] /u);
  if (parts.length !== 2) return false;
  const artist = parts[0].replace(/^[^\p{L}\p{N}]+/u, "").trim();
  const song = parts[1].replace(TRACK_SECTION, " ").replace(TRACK_NOTE, "").trim();
  if (!/^[가-힣a-z0-9.'&,()\- ]{1,48}$/u.test(artist) || !/[가-힣a-z]/u.test(artist)) return false;
  if (song.length > 72 || !/[가-힣a-z]/u.test(song)) return false;
  return !/방종|방송|합방|저챗|잡담|공지|일정|점검|클립|하이라이트|게임|공략|패치|테스트|브이로그|예고|후기/u.test(`${artist} - ${song}`);
}

function insideParentheses(text, index) {
  let depth = 0;
  for (let i = 0; i < index; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && depth > 0) depth--;
  }
  return depth > 0;
}

function countSpeakers(text) {
  const names = new Set();
  const labels = /(?<![(\p{L}\p{N}@#])([가-힣a-z0-9]{1,10})\s*[:)]\s*(?=[\p{L}\p{N}"'“‘.!?])/gu;
  for (const match of text.matchAll(labels)) {
    const name = match[1];
    if (insideParentheses(text, match.index)) continue;
    if (/^(?:공지|제목|출처|편집|원곡|자막|시간|속보|문제|정답|주의|요약|채팅|웃음|당황|속마음|좌|우|왼쪽|오른쪽|이미지|음원|방제|상태|소리|도네)$/u.test(name)) continue;
    if (/시발|씨발|시팔|씨팔|병신|새끼|존나|지랄|미친/u.test(name)) continue;
    const hangul = name.match(/[가-힣]/gu)?.length ?? 0;
    if (hangul * 2 > name.length) names.add(name);
    if (names.size === 2) break;
  }
  return names.size;
}

export function scoreClip(title) {
  const text = normalizeTitle(title);
  return Object.fromEntries(RULES.map(([tag, rules]) => {
    // 다른 태그와 같은 태그의 별도 근거는 남긴다.
    let visible = text;
    for (const mask of MASKS[tag] ?? []) visible = visible.replace(mask, " ");
    const speakers = tag === "합방" ? countSpeakers(visible) : 0;
    let sum = 0;
    for (const [weight, rule] of rules) {
      const hit = typeof rule === "function" ? rule(visible, speakers) : rule.test(visible);
      if (hit) sum += weight;
    }
    return [tag, Math.min(tag === "사고/레전드" ? 12 : 9, sum)];
  }));
}

export function classifyClip(title) {
  const scores = scoreClip(title);
  const tags = Object.keys(scores).filter(tag => scores[tag] >= 4)
    .sort((a, b) => scores[b] - scores[a]);
  return { primaryTag: tags[0] ?? "기타", secondaryTags: tags.slice(1, 3) };
}
