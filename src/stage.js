// 🎤 콘서트 무대·멤버 등장 감지 — 공식 채널 채팅에서 짧은 창(기본 30초) 동안
//    특정 멤버의 이름·애칭·오시마크가 일정 횟수(기본 8회) 이상 몰리면 그 멤버가 무대에 올랐다고 봅니다.
//
//   · 채팅 원문은 저장하지 않고 "언제 몇 번 언급됐는지"만 셉니다.
//   · 같은 멤버는 쿨다운(기본 4분) 동안 다시 알리지 않아 도배를 막습니다.
//   · 공개 서버 전체로 쏘지 않습니다 — 세션 타임라인에 [멤버 등장: OOO] 태그로 남기고,
//     STAGE_ALERT_CHANNEL_ID 를 정해 둔 개인/테스트 채널에만 조용히 보냅니다.

export const STAGE_DEFAULTS = {
  windowMs: 30 * 1000,
  minMentions: 8,
  cooldownMs: 4 * 60 * 1000,
};

// 멤버별 이름·애칭·오시마크 키워드(스텔라이브 15명).
export const MEMBER_ALIASES = {
  yuni: ["아야츠노 유니", "아야츠노", "유니", "야츠노", "☪"],
  huya: ["사키하네 후야", "사키하네", "후야", "💜"],
  hina: ["시라유키 히나", "시라유키", "히나", "🎀"],
  mashiro: ["네네코 마시로", "네네코", "마시로", "🧇"],
  lize: ["아카네 리제", "아카네", "리제", "🍷"],
  tabi: ["아라하시 타비", "아라하시", "타비", "🧭"],
  shibuki: ["텐코 시부키", "텐코", "시부키", "⛩"],
  rin: ["아오쿠모 린", "아오쿠모", "린", "☁"],
  nana: ["하나코 나나", "하나코", "나나", "🔫"],
  riko: ["유즈하 리코", "유즈하", "리코", "⚔"],
  toa: ["시즈키 토아", "시즈키", "토아", "🪦"],
  rang: ["코가네 랑", "코가네", "랑이", "랑", "🐯"],
  hiyori: ["하나요 히요리", "하나요", "히요리", "👻"],
  mary: ["토키노 메리", "토키노", "메리", "🪡"],
  gangji: ["강지", "🥔"],
};

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// '아야츠노 유니' 처럼 띄어쓰기가 달라도 잡히게 \s* 로 잇고,
// '그린'·'어린이'·'타비랑' 처럼 앞 글자에 붙은 경우는 빼려고 한글 앞 경계를 둡니다.
function patternOf(alias) {
  const parts = String(alias).trim().split(/\s+/).filter(Boolean).map(escapeRegExp);
  if (!parts.length) return null;
  return new RegExp(`(?<![가-힣])${parts.join("\\s*")}`, "i");
}

const MATCHERS = Object.freeze(
  Object.entries(MEMBER_ALIASES).map(([id, aliases]) => ({
    id,
    patterns: aliases.filter((alias) => /[가-힣]/.test(alias)).map(patternOf).filter(Boolean),
    emojis: aliases.filter((alias) => !/[가-힣]/.test(alias)).map((alias) => alias.replace(/\uFE0F/g, "")),
  }))
);

/** 채팅 한 줄에서 언급된 멤버 id 목록(한 메시지에서 여러 멤버가 나오면 모두). */
export function matchStageMentions(text) {
  const raw = String(text == null ? "" : text).replace(/\uFE0F/g, "");
  if (!raw.trim()) return [];
  const out = [];
  for (const matcher of MATCHERS) {
    if (matcher.emojis.some((emoji) => raw.includes(emoji))) {
      out.push(matcher.id);
      continue;
    }
    if (matcher.patterns.some((re) => re.test(raw))) out.push(matcher.id);
  }
  return out;
}

/**
 * 짧은 창 동안 멤버 이름 언급 횟수를 세는 감지기.
 * @param {{windowMs?:number, minMentions?:number, cooldownMs?:number}} options
 */
export function createStageDetector(options = {}) {
  const windowMs = Math.max(1000, Number(options.windowMs) || STAGE_DEFAULTS.windowMs);
  const minMentions = Math.max(1, Math.floor(Number(options.minMentions) || STAGE_DEFAULTS.minMentions));
  const cooldownMs = Math.max(0, Number(options.cooldownMs) || STAGE_DEFAULTS.cooldownMs);
  const hits = new Map(); // memberId -> [at...]
  const lastEmit = new Map(); // memberId -> at

  function prune(list, at) {
    const cutoff = at - windowMs;
    while (list.length && list[0] < cutoff) list.shift();
    return list;
  }

  return {
    windowMs,
    minMentions,
    cooldownMs,
    /** 채팅 한 줄을 기록합니다. 언급된 멤버 id 목록을 돌려줍니다. */
    record(text, at = Date.now()) {
      const ids = matchStageMentions(text);
      for (const id of ids) {
        const list = hits.get(id) || [];
        list.push(Number(at) || Date.now());
        prune(list, Number(at) || Date.now());
        if (list.length > 1000) list.splice(0, list.length - 1000);
        hits.set(id, list);
      }
      return ids;
    },
    /** 지금 시각 기준으로 기준을 넘은 멤버들의 등장 이벤트를 냅니다(같은 멤버는 쿨다운 동안 한 번). */
    flush(at = Date.now()) {
      const t = Number(at) || Date.now();
      const events = [];
      for (const [id, list] of hits) {
        prune(list, t);
        if (list.length < minMentions) continue;
        const last = Number(lastEmit.get(id) || 0);
        if (last && t - last < cooldownMs) continue;
        lastEmit.set(id, t);
        events.push({ memberId: id, mentions: list.length, windowMs, at: t });
      }
      events.sort((a, b) => b.mentions - a.mentions);
      return events;
    },
    state() {
      const counts = {};
      for (const [id, list] of hits) counts[id] = list.length;
      return { counts, lastEmit: Object.fromEntries(lastEmit) };
    },
    reset() {
      hits.clear();
      lastEmit.clear();
    },
  };
}
