// /다른시점 합방 목록 읽기 — 실제 목록과 테스트용 예시를 분리해서 불러옵니다.
//   · src/data/pov-events.js  실제 등록 목록 (fixture 표시·demo- ID 는 실수로 들어가도 거름)
//   · src/pov/fixtures.js     예시 목록 — POV_FIXTURE=1 일 때만 붙습니다.

import REAL_EVENTS from "../data/pov-events.js";
import FIXTURE_EVENTS from "./fixtures.js";

export function fixtureMode(env) {
  return String((env && env.POV_FIXTURE) || "") === "1";
}

export function isFixtureEvent(event) {
  if (!event || typeof event !== "object") return false;
  if (event.fixture === true) return true;
  return String(event.eventId || "").trim().toLowerCase().startsWith("demo-");
}

/** 운영에서 읽지 않아야 할 예시 데이터를 걸러 냅니다. */
export function realEventsOnly(events) {
  return (Array.isArray(events) ? events : []).filter((event) => event && !isFixtureEvent(event));
}

export function loadPovEvents({ env } = {}) {
  const real = realEventsOnly(REAL_EVENTS);
  if (!fixtureMode(env)) return real;
  const fixtures = Array.isArray(FIXTURE_EVENTS) ? FIXTURE_EVENTS : [];
  return [...fixtures, ...real];
}
