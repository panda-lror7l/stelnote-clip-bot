// 서버별 실시간 알림 민감도. 한 곳에서만 정해 두고 저장소·명령·발송이 같이 본다.
//
//   normal    보통 (기본)  기존 기준 그대로 — 급등 평소의 2.2배 · 분당 30건
//   sensitive 민감         더 자주 — 급등 평소의 1.6배 · 분당 20건
//   quiet     조용         레전드만 — 급등 평소의 3.5배 · 분당 50건
//
// ? 몰림·활발 기준도 같은 결로 함께 조금씩 올리고 내린다.
// 기존 data/settings.json 의 서버에는 값이 없으므로 읽을 때 normal 로 채운다.

export const SENSITIVITIES = ["normal", "sensitive", "quiet"];
export const SENSITIVITY_DEFAULT = "normal";

export const SENSITIVITY_LABEL = {
  normal: "보통",
  sensitive: "민감",
  quiet: "조용",
};

export const SENSITIVITY_DESCRIPTION = {
  normal: "기본 기준 (평소의 2.2배 · 분당 30건)",
  sensitive: "더 자주 (평소의 1.6배 · 분당 20건)",
  quiet: "레전드만 (평소의 3.5배 · 분당 50건)",
};

export const SENSITIVITY_CHOICES = [
  { name: "보통 (기본)", value: "normal" },
  { name: "민감 (더 자주)", value: "sensitive" },
  { name: "조용 (레전드만)", value: "quiet" },
];

/** 민감도별로 바꿔 끼우는 실시간 판정 기준. normal 은 기존 기준을 그대로 쓴다. */
export const SENSITIVITY_PRESETS = {
  sensitive: {
    ratio: 1.6,
    minPerMin: 20,
    questionRatio: 1.4,
    questionMinPerMin: 18,
    activeRatio: 1.3,
    activeMinPerMin: 60,
  },
  quiet: {
    ratio: 3.5,
    minPerMin: 50,
    questionRatio: 2.6,
    questionMinPerMin: 40,
    activeRatio: 2.0,
    activeMinPerMin: 120,
  },
};

/** 모르는 값은 기본값(보통)으로. */
export function normalizeSensitivity(value) {
  return SENSITIVITIES.includes(value) ? value : SENSITIVITY_DEFAULT;
}

/** 기본 설정 위에 그 민감도의 기준을 덮어쓴다. 보통이면 그대로 돌려준다. */
export function sensitivityConfig(base = {}, sensitivity = SENSITIVITY_DEFAULT) {
  const key = normalizeSensitivity(sensitivity);
  if (key === SENSITIVITY_DEFAULT) return { ...(base || {}) };
  return { ...(base || {}), ...SENSITIVITY_PRESETS[key] };
}

/** 화면에 쓸 짧은 이름. 예: "민감 (더 자주)". */
export function sensitivityLabel(sensitivity) {
  const key = normalizeSensitivity(sensitivity);
  const short = SENSITIVITY_LABEL[key];
  if (key === SENSITIVITY_DEFAULT) return `${short} (기본)`;
  if (key === "sensitive") return `${short} (더 자주)`;
  return `${short} (레전드만)`;
}
