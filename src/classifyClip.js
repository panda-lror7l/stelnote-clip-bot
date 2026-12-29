// 배열 순서가 동점 우선순위다. 한 행은 한 번만 가산한다.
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
  ]],
  ["노래", [
    [7, /노래방에서\s*(?:부른|부르|불렀|불러)|노래\s*(?:하|해|했|한|할|를?\s*(?:부르|불러|불렀|부른|부를))|노래방송|노래뱅|노래\s*라이브|열창|가창|불러\s*보았다|우타와꾸/u],
    [6, /듀엣|커버\s*(?:곡|송|무대)|(?:곡|노래|신곡)\s*커버|고음\s*(?:도전|폭발)|아카펠라|(?<![a-z])(?:singing|song cover)(?![a-z])/u],
    [4, /노래(?!방|기)|신곡|자작곡|신청곡|애창곡/u],
    [2, /고음|음이탈|후렴|가사|음정/u],
  ]],
  ["게임", [
    [7, /발로란트|마인크래프트|오버워치|리그\s*오브\s*레전드|배틀그라운드|로스트아크|(?<![a-z])(?:valorant|minecraft|league of legends)(?![a-z])/u],
    [6, /(?<![가-힣])(?:롤|마크|배그|옵치|발로)(?=$|[^\p{L}\p{N}]|에서|하다|하는|한판|중|랭크)|랭크\s*전|보스\s*(?:전|클리어)|펜타\s*킬|트리플\s*킬|[1-9]\d*\s*킬|한타|플레이\s*영상/u],
    [5, /게임|(?<![가-힣])겜(?:방|중|하|플레이)|(?<![a-z])gaming(?![a-z])/u],
    [2, /클러치|승리|패배|공략|랭크/u],
  ]],
  ["토크", [
    [7, /저스트\s*채팅|저챗|잡담|수다|토크(?!나이저|렌치)|라디오|고민\s*상담|질의응답|(?<![a-z])(?:just chatting|q\s*&\s*a)(?![a-z])/u],
    [5, /썰(?:을|풀|방|전|(?=$|[^\p{L}\p{N}]))|이야기|얘기|사연\s*(?:읽|소개)|근황|인터뷰|소통\s*방송/u],
    [2, /티키타카|채팅창|질문|리액션/u],
  ]],
];

const MASKS = {
  "노래": /(?:코인\s*)?노래\s*방(?!송|에서\s*(?:부른|부르|불렀|불러))|노래(?:는|를)?\s*(?:안\s*(?:해|하|부)|못\s*부|아님|없이)|노래\s*방송\s*취소/gu,
  "게임": /게임(?:은|이)?\s*(?:끝(?!판왕)|종료|안\s*(?:해|하)|아님)|게임\s*(?:회사|개발자|산업)|롤(?:케이크|러코스터|모델)|발로\s*(?:차|찼|걷|뛰)|마크\s*트웨인/gu,
  "합방": /합방(?:은|이|도)?\s*(?:아님|아니|취소|불발|없|안\s*(?:해|하)|끝)|합방송국/gu,
  "사고/레전드": /리그\s*오브\s*레전드|(?:방송|송출|음향|마이크)\s*사고(?:는|가)?\s*(?:아님|아니|없)|레전드\s*아님/gu,
  "토크": /토크\s*쇼\s*취소|잡담\s*없이|토크\s*(?:렌치|나이저)/gu,
};

function normalizeTitle(title) {
  if (typeof title !== "string") throw new TypeError("title은 문자열이어야 합니다.");
  return title.normalize("NFKC").toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/gu, "")
    .replace(/[_\s]+/gu, " ").trim();
}

export function scoreClip(title) {
  const text = normalizeTitle(title);
  return Object.fromEntries(RULES.map(([tag, rules]) => {
    // 해당 범주의 표현만 가려 다른 주제 및 같은 범주의 별도 근거를 보존한다.
    const visible = text.replace(MASKS[tag], " ");
    const sum = rules.reduce((n, [weight, re]) => n + (re.test(visible) ? weight : 0), 0);
    return [tag, Math.min(tag === "사고/레전드" ? 12 : 9, sum)];
  }));
}

export function classifyClip(title) {
  const scores = scoreClip(title);
  const tags = Object.keys(scores).filter(tag => scores[tag] >= 4)
    .sort((a, b) => scores[b] - scores[a]); // ES2019 이상 안정 정렬
  return { primaryTag: tags[0] ?? "기타", secondaryTags: tags.slice(1, 3) };
}
