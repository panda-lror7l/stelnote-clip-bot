// /다른시점 세션 — 프로세스 메모리에만 15분 둡니다(외부 저장소 없음).
//   15분이 지난 세션은 get() 에서 바로 버리고, 1분마다 sweep() 으로도 정리합니다.
//   타이머는 unref() 라서 프로세스 종료를 막지 않습니다.

export const POV_SESSION_TTL_MS = 15 * 60 * 1000;
export const POV_SESSION_TTL_SEC = POV_SESSION_TTL_MS / 1000;
export const POV_SESSION_SWEEP_MS = 60 * 1000;

export function createPovSessionStore({
  ttlMs = POV_SESSION_TTL_MS,
  sweepMs = POV_SESSION_SWEEP_MS,
  now = Date.now,
  autoSweep = true,
} = {}) {
  const sessions = new Map();
  let timer = null;

  function sweep(at = now()) {
    let removed = 0;
    for (const [id, session] of sessions) {
      if (!session || !Number.isFinite(session.expiresAt) || session.expiresAt <= at) {
        sessions.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  function save(session) {
    if (!session || !session.id) return false;
    if (!Number.isFinite(session.expiresAt)) session.expiresAt = now() + ttlMs;
    sessions.set(session.id, session);
    return true;
  }

  function get(id, at = now()) {
    if (!id) return null;
    const session = sessions.get(id);
    if (!session) return null;
    if (!Number.isFinite(session.expiresAt) || session.expiresAt <= at) {
      sessions.delete(id);
      return null;
    }
    return session;
  }

  function remove(id) {
    return sessions.delete(id);
  }

  function clear() {
    sessions.clear();
  }

  function size() {
    return sessions.size;
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => sweep(), Math.max(1000, Number(sweepMs) || POV_SESSION_SWEEP_MS));
    if (typeof timer.unref === "function") timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  if (autoSweep) start();
  return { save, get, remove, sweep, clear, size, start, stop };
}

/** 봇 프로세스가 같이 쓰는 기본 세션 저장소. */
export const povSessions = createPovSessionStore();
